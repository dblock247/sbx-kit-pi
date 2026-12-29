FROM ubuntu:26.10

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ARG NODE_VERSION=26.7.0
ARG NVM_VERSION=v0.40.7
ARG DOTNET_CHANNEL=11.0
ARG PLAYWRIGHT_VERSION=1.66.0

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
        git \
        passwd \
        tar \
        gzip \
        util-linux \
        fd-find \
        jq \
        libatomic1 \
        libicu78 \
        libnss3-tools \
        ripgrep \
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

RUN groupmod --new-name agent ubuntu \
    && usermod --login agent --home /home/agent --move-home --shell /usr/bin/zsh ubuntu \
    && mkdir -p /home/agent/workspace /home/agent/.local/bin \
        /home/agent/.local/share /home/agent/.local/state \
        /home/agent/.docker/sandbox/locks /home/agent/.pi/agent \
    && install -d -m 0700 /home/agent/.chrome-profile \
    && chown -hR agent:agent /home/agent

COPY --chown=agent:agent files/.aliases /home/agent/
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

RUN unset NPM_CONFIG_PREFIX npm_config_prefix \
    && mkdir -p "$NVM_DIR" \
    && curl -fsSL https://vite.plus | bash \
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
    && rm /tmp/dotnet-install.sh \
    && sh -c "$(curl -fsSL https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)" "" --unattended \
    && printf '\n[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"\n[ -f ~/.aliases ] && source ~/.aliases\n' >> ~/.zshrc \
    && printf '\neval "$(starship init zsh)"' >> ~/.zshrc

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

# Seed the profile before Pi adds the bundled packages to settings.json.
COPY --chown=agent:agent files/agent/ /home/agent/.pi/agent/
COPY files/agent/models.json files/agent/settings.json /usr/local/share/pi/agent/
COPY --chown=agent:agent files/mqtt/ /home/agent/.local/share/pi-mqtt-agents/

RUN rex skill setup --agent pi \
    && test -s "$HOME/.agents/skills/rex/SKILL.md"

RUN npm ci --prefix /home/agent/.local/share/pi-mqtt-agents \
    --omit=dev --omit=peer --ignore-scripts

# Pi stores both the package list and npm modules under $HOME/.pi/agent.
RUN pi install npm:@dietrichgebert/ponytail --no-approve \
    && pi install npm:pi-subagents --no-approve \
    && pi install npm:pi-web-access --no-approve \
    && pi install npm:pi-intercom --no-approve \
    && pi install npm:@rolemodel/pi-omlx --no-approve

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
COPY files/startup/APPEND_SYSTEM.md files/startup/mqtt-policy.ts /usr/local/share/pi/startup/
ENTRYPOINT ["/usr/local/share/pi/startup/start-pi"]
CMD []
