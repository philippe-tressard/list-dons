FROM node:22-alpine
WORKDIR /app

# Dépendances (couche cache)
COPY package*.json ./
RUN npm ci --omit=dev

# Code (propriété de root, en lecture seule pour le compte du serveur)
COPY . .
# Le dossier des données appartient au compte du serveur : un volume NEUF en hérite.
# Un volume existant est remis à ce compte par le service `proprietaire` du compose.
RUN mkdir -p /app/data && chown node:node /app/data

# production : Express ne sert jamais la pile d'une erreur (claude-config#777).
ENV PORT=8080 NODE_ENV=production
EXPOSE 8080

# Healthcheck simple (sans dépendance externe)
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+ (process.env.PORT||8080) +'/api/session',r=>process.exit(r.statusCode<500?0:1)).on('error',()=>process.exit(1))"

# Compte non root de l'image node (uid 1000) — ticket #48, claude-config#778.
USER node

CMD ["node", "server.js"]
