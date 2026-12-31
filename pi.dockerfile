FROM ubuntu:26.10

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ARG NODE_VERSION=26.7.0
ARG NVM_VERSION=v0.40.7
ARG DOTNET_CHANNEL=11.0
ARG PLAYWRIGHT_VERSION=1.66.0
ARG DOTFILES_REV=be60d5912c097215f824dfe518d3ed67bdcd72e6ee22017730073497e9330c2e

ENV NVM_DIR=/home/agent/.nvm
ENV DOTNET_ROOT=/home/agent/.dotnet
ENV NPM_CONFIG_PREFIX=""
ENV PATH="${NVM_DIR}/versions/node/v${NODE_VERSION}/bin:${DOTNET_ROOT}:${PATH}"
ENV SHELL=/usr/bin/zsh

USER root

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        curl \
        gcc \
        git \
        make \
        neovim \
        passwd \
        tar \
        gzip \
        util-linux \
        fd-find \
        jq \
        libatomic1 \
        libc6-dev \
        libicu78 \
        libnss3-tools \
        ripgrep \
        stow \
        tree-sitter-cli \
        unzip \
        vim \
        zsh \
        iputils-ping \
        fonts-liberation \
        fonts-noto-core \
        fonts-noto-color-emoji \
        novnc \
        socat \
        websockify \
        x11vnc \
        xauth \
        xvfb \
    && curl -sS https://starship.rs/install.sh | sh -s -- --yes \
    && curl -fsSL https://pkgs.superlogical.com/rex/install.sh | sh -s -- --tarball \
    && rex version

# Let Zim initialize completions, while keeping the kit toolchain available to Zsh.
RUN printf '\nskip_global_compinit=1\n[ ! -r "$HOME/.config/vite-plus/env" ] || . "$HOME/.config/vite-plus/env"\n' >> /etc/zsh/zshenv \
    && printf '\n[ ! -s "$NVM_DIR/nvm.sh" ] || . "$NVM_DIR/nvm.sh"\n' >> /etc/zsh/zshrc

RUN groupmod --new-name agent ubuntu \
    && usermod --login agent --home /home/agent --move-home --shell /usr/bin/zsh ubuntu \
    && mkdir -p /home/agent/workspace /home/agent/.local/bin \
        /home/agent/.local/share /home/agent/.local/state \
        /home/agent/.docker/sandbox/locks /home/agent/.pi/agent \
    && install -d -m 0700 /home/agent/.chrome-profile \
    && chown -hR agent:agent /home/agent

COPY files/fonts/ /usr/local/share/

ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    REQUESTS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

ENV HOME=/home/agent \
    PATH="/home/agent/.local/bin:${PATH}" \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    CHROME_BIN=/usr/local/bin/chromium

USER agent
ENV IS_SANDBOX=1
ARG PI_VERSION=1.7.0

# Vite+ writes a personal zshenv. Use the global zshenv above to load Vite+
# instead, leaving the personal file for Stow.
RUN test ! -e "$HOME/.zshenv" && test ! -L "$HOME/.zshenv" \
    && curl -fsSL https://vite.plus | bash \
    && test -s "$HOME/.config/vite-plus/env" \
    && rm -f "$HOME/.zshenv"

RUN unset NPM_CONFIG_PREFIX npm_config_prefix \
    && mkdir -p "$NVM_DIR" \
    && curl -fsSL \
        "https://raw.githubusercontent.com/nvm-sh/nvm/${NVM_VERSION}/install.sh" \
        | PROFILE=/dev/null NODE_VERSION= bash \
    && source "$NVM_DIR/nvm.sh" \
    && nvm install "$NODE_VERSION" \
    && nvm alias default "$NODE_VERSION" \
    && nvm cache clear \
    && npm install -g typescript "@earendil-works/pi-coding-agent@${PI_VERSION}" @angular/cli opensrc \
        "playwright@${PLAYWRIGHT_VERSION}" \
    && git config --global user.name "Londre Blocker" \
    && git config --global user.email "londre.blocker@gmail.com" \
    && git config --global core.editor "vim" \
    && curl -fsSL https://dot.net/v1/dotnet-install.sh \
        -o /tmp/dotnet-install.sh \
    && bash /tmp/dotnet-install.sh \
        --channel "$DOTNET_CHANNEL" \
        --install-dir "$DOTNET_ROOT" \
    && rm /tmp/dotnet-install.sh

# Stow the pinned dotfiles and install Zim modules before publishing the image.
RUN git clone https://github.com/dblock247/dots.git "$HOME/.dots" \
    && git -C "$HOME/.dots" checkout --detach "$DOTFILES_REV" \
    && (cd "$HOME/.dots" && stow --no-folding .) \
    && zsh -lic 'test -s "$ZIM_HOME/init.zsh" && alias dots >/dev/null && starship prompt >/dev/null'

USER root
RUN HOME=/root npx --yes "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
    && browser=$(node -p "require('$(npm root -g)/playwright').chromium.executablePath()") \
    && test -x "$browser" \
    && ln -s "$browser" "$PLAYWRIGHT_BROWSERS_PATH/chromium-bin" \
    && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH" \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0755 files/chromium files/sandbox-browser /usr/local/bin/
USER agent
RUN "$CHROME_BIN" --version

# Keep bundled sources visible when ~/.opensrc is bind-mounted.
RUN OPENSRC_HOME="$HOME/.local/share/opensrc-bundled" opensrc fetch https://github.com/vercel-labs/ui

# Install a reference copy; mounted projects manage their own dependencies.
RUN npm install --prefix "$HOME/.local/share/ui-sdk" --ignore-scripts \
        @ui-sdk/core @ui-sdk/react @ui-sdk/angular @ui-sdk/vue @ui-sdk/svelte @ui-sdk/solid @ui-sdk/web \
        'react@^19' 'react-dom@^19' '@angular/core@^21' \
    && npx --yes skills@latest add vercel-labs/ui --skill ui-sdk --global --agent pi --yes --copy --no-telemetry \
    && test -s "$HOME/.agents/skills/ui-sdk/SKILL.md"

# Pi installs the default npm packages into the active profile on first launch.
COPY --chown=agent:agent files/agent/ /home/agent/.pi/agent/
COPY files/agent/models.json files/agent/settings.json /usr/local/share/pi/agent/
COPY --chown=agent:agent files/mqtt/ /home/agent/.local/share/pi-mqtt-agents/

RUN rex skill setup --agent pi \
    && test -s "$HOME/.agents/skills/rex/SKILL.md"

RUN npm ci --prefix /home/agent/.local/share/pi-mqtt-agents \
    --omit=dev --omit=peer --ignore-scripts

# Fix only mismatches to avoid copying the installed toolchains into another layer.
USER root
RUN find /home/agent \( ! -user agent -o ! -group agent \) -exec chown -h agent:agent {} +
USER agent
RUN wrong_owner=$(find /home/agent \( ! -user agent -o ! -group agent \) -print -quit) \
    && { test -z "$wrong_owner" || { printf 'Unexpected ownership: %s\n' "$wrong_owner" >&2; exit 1; }; }

VOLUME ["/home/agent/.chrome-profile"]
WORKDIR /home/agent/workspace
# Install the policy after mounts are in place, then load MQTT from the image.
COPY --chmod=0755 files/startup/start-pi /usr/local/share/pi/startup/
COPY files/startup/APPEND_SYSTEM.md files/startup/mqtt-policy.ts files/startup/seed-pi-packages.mjs /usr/local/share/pi/startup/
ENTRYPOINT ["/usr/local/share/pi/startup/start-pi"]
CMD []
