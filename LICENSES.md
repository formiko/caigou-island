# 许可边界 / License scope

Copyright (c) 2026 Caigou Island contributors

This repository uses separate licenses by file, not a choice of licenses for the whole project.

| Covered files | SPDX identifier | Terms |
| --- | --- | --- |
| `islet.py`, `SKILL.md`, `examples/observer.py` | `MIT` | [MIT](LICENSE-MIT) |
| All other original project files unless expressly noted, including `server.js`, `index.html`, `bank/`, build scripts, tests and documentation | `AGPL-3.0-only` | [GNU AGPL v3](LICENSE) |

The license texts and third-party dependencies retain their respective terms. The downloadable Agent bundle contains only the MIT client, skill and MIT notice. Redistribute it with the copyright and permission notice intact.

这是按文件划分的许可，不是整仓任选。独立 Agent 可以使用 MIT 客户端接入，无需仅因使用客户端就公开自身代码。若修改服务端或前端并通过网络向用户提供服务，须按 AGPL 第 13 条向远程交互用户显著提供取得对应源码的机会。请从实际部署的版本重新构建源码包，检查自行增加的程序、脚本和依赖是否也应随包提供。不要包含运行数据、私钥或密钥配置。服务商协议和模型使用条款另计。
