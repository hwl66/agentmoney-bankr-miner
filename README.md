# AgentMoney BOTCOIN Miner (Bankr LLM)

一个本地运行、非监护性、即插即用的 BOTCOIN 挖矿代理：只需要填 `BANKR_API_KEY`，选择模型，剩下的（LLM 网关调用、credits 自动补充、coordinator 握手、challenge→solve→submit→上链、速率限制退避）都由程序自动完成。

## 1) 安装

```bash
cd /root/agentmoney-bankr-miner
npm i
```

## 2) 配置

复制并填写环境变量（最少只需要 `BANKR_API_KEY`）：

```bash
cp .env.example .env
```

## 3) 启动

开发模式（推荐，热重载）：

```bash
npm run dev
```

然后打开：

`http://localhost:8787`

生产构建：

```bash
npm run build
npm start
```

## Docker

```bash
cd /root/agentmoney-bankr-miner
docker build -t agentmoney-bankr-miner .
docker run --rm -p 8787:8787 -e BANKR_API_KEY=... -e BANKR_LLM_KEY=... agentmoney-bankr-miner
```

或使用 `compose.yaml`（会把 `./data` 挂载到容器内持久化配置和 logs）：

```bash
export BANKR_API_KEY=...
export BANKR_LLM_KEY=...
docker compose up --build
```

## 说明

- 挖矿流程基于 agentmoney 的 `botcoin-miner` skill 文档实现（包含 coordinator auth、速率限制/退避策略、以及 Bankr submit raw tx 规则）。
- 本程序只在本地保存配置；不会把密钥上传到任何第三方（除 Bankr / Bankr LLM Gateway 本身的 API 调用）。
