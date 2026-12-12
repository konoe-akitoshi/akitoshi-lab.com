FROM ghcr.io/static-web-server/static-web-server:2-alpine
COPY dist/ /home/sws/public
ENV SERVER_PORT=80
ENV SERVER_LOG_LEVEL=info
# /links のような末尾スラッシュなしの URL も、308 を挟まず直接返す
ENV SERVER_REDIRECT_TRAILING_SLASH=false
COPY sws.toml /etc/sws.toml
ENV SERVER_CONFIG_FILE=/etc/sws.toml
EXPOSE 80
