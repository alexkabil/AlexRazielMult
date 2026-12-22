FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
# dossier du journal d'expérimentation (à monter en volume)
RUN mkdir -p data && chown node:node data
ENV PORT=2567
EXPOSE 2567
USER node
CMD ["node", "server/index.js"]
