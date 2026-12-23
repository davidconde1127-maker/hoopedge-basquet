FROM node:20-alpine
WORKDIR /app
COPY . .
CMD ["node", "--max-old-space-size=380", "server.js"]
