FROM node:20-alpine

WORKDIR /app
COPY server.mjs ./server.mjs

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    SYNC_DATA_DIR=/data \
    SYNC_NODE_NAME=aliyun

RUN mkdir -p /data && chown -R node:node /app /data
USER node

VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "server.mjs"]
