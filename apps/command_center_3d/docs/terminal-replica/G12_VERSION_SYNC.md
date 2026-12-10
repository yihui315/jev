# G12 版本同步与成果保护报告

## 执行结论：PASS

## 1. Git 核验

| 项 | 结果 |
|---|---|
| 本地 HEAD 完整 SHA | `a378d557d8630044447c819edfbdd53710a89e5b` |
| origin 地址 | `https://github.com/yihui315/jev.git`（fetch/push 一致） |
| 当前分支 | `feat/jev-terminal-video-replica` |
| 待推送提交 | 3 个（87fa1b5、4746356、a378d55） |

## 2. 工作区未提交文件处理

| 文件/目录 | 处理 |
|---|---|
| `scripts/verify-minimax-keys.mjs`（已修改） | ✅ 保留既有修改，不混入提交 |
| `docs/commercial/` | ✅ 保留，不删除不混入 |
| `ops/` | ✅ 保留 |
| `quantproof/` | ✅ 保留 |
| `sales/` | ✅ 保留 |
| `docs/terminal-replica/playwright/actual.png` | 本次 Playwright 重跑产物，纳入证据 |

## 3. 敏感信息扫描

对 `origin/master..HEAD` 的全部改动扫描 API Key/Token/私钥/密码模式：

- **结果：CLEAN**（无真实敏感信息）
- 命中的 `secrets.CLOUDFLARE_API_TOKEN`、`JEV_PREVIEW_PASSWORD`、`JEV_PAPER_LEDGER_SECRET` 等均为 GitHub Actions 占位符引用（`${{ secrets.* }}`），且属于**更早已推送的历史**，不在本次 3 个提交内。
- `ci-synthetic-staging-password-123456` 为明确标注的合成测试密码，非真实凭据。

## 4. 推送结果

- 命令：`git push origin feat/jev-terminal-video-replica`（无 force，无直接合并 master）
- **成功**：`[new branch] feat/jev-terminal-video-replica -> feat/jev-terminal-video-replica`
- `git ls-remote` 核实：远端 `a378d557d8630044447c819edfbdd53710a89e5b` == 本地 HEAD ✅

## 5. 本地 Git Bundle

- 路径：`docs/terminal-replica/release/wtip-v1.0-rc1.bundle`（17,061,989 字节）
- 含完整历史，可恢复（`git bundle verify` 通过）
- ref：`a378d557d8630044447c819edfbdd53710a89e5b refs/heads/feat/jev-terminal-video-replica`

## 6. acceptance.json 修复

| 修复项 | 修改前 | 修改后 |
|---|---|---|
| `head_commit` | `4746356c...`（G0-G6 提交，过期） | `a378d557...`（G7-G11 提交） |
| 新增 `source_commit` | 无 | `a378d557d8630044447c819edfbdd53710a89e5b` |
| G8 evidence 录屏 | `terminal_20s.webm`（不存在） | `page@400d3b70bf3cbf95ca8bb907eee23650.webm`（实际存在） |

## 7. 证据清单 SHA256

见 `release-manifest.json` 的 `evidence` 字段，记录全部交付文件的实际路径 + SHA256（27 个文件）。

## 关键原则遵守

- ✅ 提交自身 SHA 不写入同一提交（用 `source_commit` 字段记录源码锚点，最终提交由 release-manifest.json 独立记录）
- ✅ 禁止 force push、禁止直接合并 master
- ✅ 无真实资金交易、无额外付费、无权限扩大
