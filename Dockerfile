FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY index.js ./
COPY src ./src
ENV DATA_DIR=/data
RUN mkdir -p /data
CMD ["node", "index.js"]
