FROM node:24.22.2-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85
RUN apk add --no-cache git
WORKDIR /app
COPY --chmod=0644 catalog.mjs ./catalog.mjs
USER node
CMD ["node", "/app/catalog.mjs"]
