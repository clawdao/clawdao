# liveact-server 部署指南（指针）

> **2026-08-13（ADR-028）**：B2 舞台 + C3 录播已抽离为独立应用 **clawdao-live-studio**，ClawDao 消费但不拥有。
> 部署文档已迁移至 live-studio 仓，本文件仅保留指针。

## 新位置

- 部署指南：`clawdao-live-studio/docs/deployment.md`
- Docker 镜像：`clawdao-live-studio/infra/docker/liveact-server.Dockerfile`（+ `infra/docker-compose.yml`）

## 5 分钟速览

```bash
cd ~/Documents/projects/Hub/clawdao-live-studio/infra
docker compose up -d liveact-server
curl http://localhost:50051/v1/info
```

ClawDao 侧连接配置：Settings → 舞台（StageSettings），默认 `http://127.0.0.1:18794`（live-studio 薄壳地址，非 liveact-server 直连）。
