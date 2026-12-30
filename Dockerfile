# Visual Compare in a container: the web app, with the test browsers it needs.
#
#   docker build -t visual-compare .
#   docker run --rm --init --ipc=host -p 127.0.0.1:4400:4400 \
#     -v "$PWD/exports:/app/exports" -v "$PWD/references:/app/references" visual-compare
#
# Then open http://127.0.0.1:4400. Keep the tag equal to the @playwright/test version in package.json.
FROM mcr.microsoft.com/playwright:v1.65.1-noble

WORKDIR /app
ENV NODE_ENV=production \
    PORT=4400 \
    # The published port reaches the app only if it listens on every address of the container.
    # The app has no sign-in: publish it on 127.0.0.1 only (-p 127.0.0.1:4400:4400).
    HOST=0.0.0.0

# The test libraries are what the app drives, so they are needed to run it.
COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .
# Figma exports and decisions are kept outside the image, in volumes.
RUN mkdir -p exports references results && chown -R pwuser:pwuser /app/exports /app/references /app/results
USER pwuser
VOLUME ["/app/exports", "/app/references"]
EXPOSE 4400

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4400)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "server/main.ts"]
