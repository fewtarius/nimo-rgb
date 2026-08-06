#!/usr/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Nimo RGB installation script.
#
# Downloads the latest nimo-rgb release from GitHub, drops it under
# Decky Loader's plugin directory, and asks plugin_loader to pick it
# up. Existing state.json is preserved across upgrades.
#
# The emdoor-wmi kernel module is a separate step - see the README.
#
# Usage:
#   curl -L https://raw.githubusercontent.com/fewtarius/nimo-rgb/main/install.sh | bash
#   ./install.sh --debug

set -euo pipefail

# ----- configuration --------------------------------------------------------

readonly PACKAGE="nimo-rgb"
readonly GITHUB_REPO="fewtarius/${PACKAGE}"
readonly GITHUB_API_URL="https://api.github.com/repos/${GITHUB_REPO}/releases/latest"
readonly HOMEBREW_PLUGINS_DIR="${HOME}/homebrew/plugins"
readonly PLUGIN_DIR="${HOMEBREW_PLUGINS_DIR}/${PACKAGE}"
readonly STATE_DIR="${HOME}/.local/share/decky/plugins/${PACKAGE}"
readonly STATE_FILE="${STATE_DIR}/state.json"

# ----- output --------------------------------------------------------------

if [[ -t 1 ]]; then
    readonly RED='\033[0;31m'
    readonly GREEN='\033[0;32m'
    readonly YELLOW='\033[1;33m'
    readonly BLUE='\033[0;34m'
    readonly NC='\033[0m'
else
    readonly RED=''; readonly GREEN=''; readonly YELLOW=''; readonly BLUE=''; readonly NC=''
fi

log_info()    { echo -e "${BLUE}[INFO]${NC} $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warning() { echo -e "${YELLOW}[WARNING]${NC} $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC} $*" >&2; }
log_debug()   { if [[ "${DEBUG:-false}" == true ]]; then echo -e "${BLUE}[DEBUG]${NC} $*" >&2; fi; }

if [[ "${1:-}" == "--debug" ]] || [[ "${DEBUG_INSTALL:-}" == "true" ]]; then
    DEBUG=true
    set -x
fi

# ----- preflight ------------------------------------------------------------

check_root() {
    if [[ "$EUID" -eq 0 ]]; then
        log_error "Do not run this script as root."
        log_error "It will use sudo internally for the steps that need it."
        exit 1
    fi
}

check_dependencies() {
    local missing=()
    for cmd in curl unzip sudo systemctl; do
        if ! command -v "$cmd" >/dev/null 2>&1; then
            missing+=("$cmd")
        fi
    done
    if [[ ${#missing[@]} -gt 0 ]]; then
        log_error "Missing required commands: ${missing[*]}"
        exit 1
    fi
}

check_homebrew_dir() {
    if [[ ! -d "$HOMEBREW_PLUGINS_DIR" ]]; then
        log_error "Decky plugins directory not found: $HOMEBREW_PLUGINS_DIR"
        log_error "Install Decky Loader first (https://decky.xyz) and rerun."
        exit 1
    fi
}

# ----- GitHub release lookup -----------------------------------------------

fetch_release_info() {
    local release_data http_code
    log_info "Fetching latest release from $GITHUB_REPO"

    local tmp
    tmp=$(mktemp)
    http_code=$(curl -sSL -o "$tmp" -w '%{http_code}' "$GITHUB_API_URL" 2>/dev/null || echo "000")

    case "$http_code" in
        200) ;;
        403) rm -f "$tmp"; log_error "GitHub API rate limit exceeded. Try again in a few minutes."; exit 1 ;;
        404) rm -f "$tmp"; log_error "No release published for $GITHUB_REPO yet."; exit 1 ;;
        *)   rm -f "$tmp"; log_error "GitHub API HTTP $http_code. Check your connection."; exit 1 ;;
    esac

    release_data=$(cat "$tmp")
    rm -f "$tmp"

    if ! command -v jq >/dev/null 2>&1; then
        echo "$release_data"
        return 0
    fi

    if ! echo "$release_data" | jq . >/dev/null 2>&1; then
        log_warning "Could not parse GitHub response as JSON"
        echo "$release_data"
        return 0
    fi

    jq -c '{tag_name: .tag_name, assets: [.assets[] | {name: .name, browser_download_url: .browser_download_url}]}' <<<"$release_data"
}

parse_release_data() {
    local release_data="$1"
    local version url

    if command -v jq >/dev/null 2>&1 \
       && echo "$release_data" | jq -e '.tag_name' >/dev/null 2>&1; then
        version=$(jq -r '.tag_name' <<<"$release_data" | sed 's/^v//')
        url=$(jq -r '.assets[] | select(.name | endswith(".zip")) | .browser_download_url' <<<"$release_data" | head -n1)
    else
        version=$(echo "$release_data" | grep -Eo '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' | head -n1 | sed -E 's/.*"([^"]+)"$/\1/' | sed 's/^v//')
        url=$(echo "$release_data" | grep -Eo '"browser_download_url"[[:space:]]*:[[:space:]]*"[^"]+"' | grep -E '\.zip"' | head -n1 | sed -E 's/.*"([^"]+)"$/\1/')
    fi

    if [[ -z "$version" || -z "$url" ]]; then
        log_error "Could not parse release tag or zip asset from API response."
        log_debug "Raw: $release_data"
        exit 1
    fi

    log_info "Latest release: v$version"
    echo "${version}|${url}"
}

# ----- install --------------------------------------------------------------

prepare_plugin_directory() {
    log_info "Preparing $PLUGIN_DIR"
    sudo mkdir -p "$PLUGIN_DIR"
    sudo chmod -R u+rwX,g+rX "$HOMEBREW_PLUGINS_DIR" 2>/dev/null || true
}

preserve_state() {
    if [[ -f "$STATE_FILE" ]]; then
        log_info "Backing up existing state.json"
        STATE_BACKUP=$(mktemp)
        cp "$STATE_FILE" "$STATE_BACKUP"
        trap '[[ -n "${STATE_BACKUP:-}" ]] && rm -f "$STATE_BACKUP"' EXIT
    fi
}

restore_state() {
    if [[ -n "${STATE_BACKUP:-}" && -f "$STATE_BACKUP" ]]; then
        mkdir -p "$STATE_DIR"
        cp "$STATE_BACKUP" "$STATE_FILE"
        rm -f "$STATE_BACKUP"
        log_info "Restored state.json"
    fi
}

download_and_install() {
    local version="$1" url="$2" workdir="$3"
    local zip="${workdir}/${PACKAGE}.zip"

    log_info "Downloading $url"
    if ! curl -fL --retry 3 -o "$zip" "$url"; then
        log_error "Download failed"
        exit 1
    fi

    log_info "Extracting"
    if ! unzip -q "$zip" -d "$workdir"; then
        log_error "Extraction failed - the archive may be corrupt."
        exit 1
    fi

    # The zip from the Decky CLI flattens the plugin into a top-level
    # directory matching the package name.
    if [[ ! -d "$workdir/$PACKAGE" ]]; then
        log_error "Archive missing expected '$PACKAGE' directory."
        log_debug "Contents: $(ls -la "$workdir")"
        exit 1
    fi

    log_info "Installing into $PLUGIN_DIR"
    sudo rsync -a --delete \
        --exclude '.git' --exclude '__pycache__' \
        "$workdir/$PACKAGE/" "$PLUGIN_DIR/"

    # Decky Loader v3+ expects the frontend at dist/index.js. The Decky
    # CLI may flatten dist/ contents; recreate it from index.js if so.
    if [[ ! -d "$PLUGIN_DIR/dist" ]] && [[ -f "$PLUGIN_DIR/index.js" ]]; then
        log_info "Reconstructing dist/ for Decky Loader v3+"
        sudo mkdir -p "$PLUGIN_DIR/dist"
        sudo cp "$PLUGIN_DIR/index.js" "$PLUGIN_DIR/dist/index.js"
        [[ -f "$PLUGIN_DIR/index.js.map" ]] && sudo cp "$PLUGIN_DIR/index.js.map" "$PLUGIN_DIR/dist/index.js.map"
    fi

    # Files arrive world-readable from the tarball; Decky runs as the
    # current user, and emdoor-wmi v0.3+ owns the LED class device the
    # same way.
    sudo chown -R "$(id -un):$(id -gn)" "$PLUGIN_DIR"
    restore_state
}

restart_plugin_loader() {
    log_info "Restarting plugin_loader"
    if ! sudo systemctl restart plugin_loader.service; then
        log_warning "systemctl restart failed - you may need to do it manually:"
        log_warning "    sudo systemctl restart plugin_loader.service"
        exit 1
    fi
    sleep 2
    if sudo systemctl is-active --quiet plugin_loader.service; then
        log_success "plugin_loader is up"
    else
        log_warning "plugin_loader may not be active - check: sudo systemctl status plugin_loader.service"
    fi
}

print_summary() {
    local version="$1"
    cat <<EOF

${GREEN}Nimo RGB v$version installed.${NC}

  Open the Decky Loader overlay (QAM button -> plug icon) and find
  Nimo RGB. If "No emdoor-wmi zones found" appears, the emdoor-wmi
  kernel module is not loaded yet - see the README for setup.

EOF
}

# ----- main -----------------------------------------------------------------

main() {
    check_root
    check_dependencies
    check_homebrew_dir

    local workdir
    workdir=$(mktemp -d)
    trap 'rm -rf "$workdir"' EXIT

    prepare_plugin_directory
    preserve_state

    local release_data info version url
    release_data=$(fetch_release_info)
    info=$(parse_release_data "$release_data")
    IFS='|' read -r version url <<<"$info"

    download_and_install "$version" "$url" "$workdir"
    restart_plugin_loader
    print_summary "$version"
}

main "$@"
