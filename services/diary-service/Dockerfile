FROM golang:1.24-alpine AS builder
WORKDIR /app
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
RUN go mod tidy && CGO_ENABLED=0 GOOS=linux go build -o /diary-service .

FROM alpine:3.21
RUN apk --no-cache add ca-certificates tzdata
COPY --from=builder /diary-service /diary-service
EXPOSE 8082
ENTRYPOINT ["/diary-service"]
