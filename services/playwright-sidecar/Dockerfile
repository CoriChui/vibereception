FROM mcr.microsoft.com/playwright:v1.58.0-noble

WORKDIR /app

# Install dependencies from package.json
COPY package.json .
RUN npm install

# Install Patchright's patched Chromium (anti-detection)
RUN npx patchright install chromium

COPY server.js site-apis.json ./

ENV PORT=3100
ENV CONCURRENT=5
ENV PAGE_TIMEOUT_MS=30000

EXPOSE 3100

# Create screenshots dir owned by pwuser before switching user
RUN mkdir -p /screenshots && chown pwuser:pwuser /screenshots

# Run as non-root user (pwuser is created by the Playwright base image)
USER pwuser

CMD ["node", "server.js"]
