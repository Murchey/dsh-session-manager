# DSH Session Manager（会话粉碎机）

DeepSeek Harness 的会话存储管理插件：查看会话磁盘占用，永久删除会话，并清理侧边栏失效条目。

> 包名：`@murchey/dsh-session-manager`　仓库：`dsh-session-manager`

## 功能

- 侧边栏「会话存储」页面：显示标题、ID、项目目录、创建日期、占用空间；支持搜索和按大小/时间排序。
- **右键会话**（或同一行的「…」菜单）直接出现「删除会话」：位于「归档」之后，带危险样式；确认层展示整族会话、数量、总字节数和附件选项，运行中的会话不可删除。确认后会**先归档被点击的会话，再删除整族会话**（与手动“先归档再删”的快速路径一致；归档时会同时停止残留活动）；成功后弹出提示并刷新侧栏目录和存储页。
- **子会话默认折叠**：点击主会话行首按钮展开/折叠；搜索自动展开匹配路径，清空搜索后恢复。勾选父会话、全选、已选统计都会包含折叠的子代理。
- 「全选已归档」「删除所选」「清理失效栏目」用于批量清理和清理残留条目。
- 默认**不限制单次删除数量**；显式配置正整数 `maxTargets` 时仍可作为可选上限。
- 同一删除能力注册为模型工具 `session_purge`，支持 `list` / `plan` / `purge`，默认要求审批确认。
- 存储页复用客户端目录中的标题，不逐行读日志；普通删除直接递归删除已规划的目录；附件引用扫描按会话 revision 缓存并发执行。

## 删除范围

- 会话日志目录：`$DSH_HOME/sessions/<project>/<session-id>/`（含历史格式代次）
- 投影缓存记录和旧版缓存种子中的该会话记录
- 仅被该会话引用、且全量扫描幸存会话后确认无人引用的附件对象
- 删除附件后清空可重建的请求图片缓存

## 安装

```bash
dsh plugin --profile <profile> add @murchey/dsh-session-manager
```

本地开发安装：

```bash
dsh plugin --profile <profile> add link:<此目录绝对路径>
```

也可以用 DSH 内置 Plugin Manager 安装本目录。本地链接失效时需重新安装。安装后侧边栏会出现「会话存储」图标，同时 `session_purge` 工具可用。

## 配置

在 profile 的 `cordis.patch.yml` 中覆盖 `session-shredder` 行：

```yaml
- id: session-shredder
  name: '@murchey/dsh-session-manager'
  config:
    requireApproval: true        # 模型工具是否请求审批，默认 true
    secureOverwrite: false       # true = 先用 0 覆盖再删除；仅尽力而为
    purgeAttachments: true       # 同时清理无引用附件
    clearRequestImageCache: true # 删除附件后清空请求图片派生缓存
    attachmentMinAgeMs: 600000   # 保护最近 10 分钟内的附件
    listLimit: 50                # 仅模型工具 action:"list" 的默认行数
    # maxTargets: 100            # 可选：显式配置正整数才限制单次批量数量，默认不限
    # dataDir: ...               # 默认 $DSH_HOME，再退回 ~/.dsh
    # sessionsRoot: ...
    # storagesRoot: ...
    # projectionCacheRoot: ...
    # attachmentsRoot: ...
    # requestImageCacheRoot: ...
```

`secureOverwrite` 受 SSD 磨损均衡、写时复制和文件系统日志影响，不能视为物理销毁保证。

## 安全

- 只删除配置的数据根内部路径，校验会话 ID、不跟随符号链接。
- 运行中的会话拒绝删除；模型工具只允许顶层会话调用，并拒绝当前会话。
- 附件只有在目标日志和缓存全部删除成功、且所有幸存会话都完成完整引用扫描后才会删除；最近 10 分钟写入的附件会跳过。
- 删除后逐一验证路径确实不存在，有残留时 `verified` 为 `false`。
- 归档 / 置顶 id 会随删除同步清理，避免侧边栏残留空条目。
- 真实删除不可恢复，请只对确认不再需要的一次性会话操作。

## 测试

```bash
npm test
```

测试覆盖删除核心、标题批量读取与缓存、51 个会话批量删除、子会话折叠与全选、右键菜单确认流程，以及 Host 路由注册和错误分支。

## License

GPL-3.0-only，见 [LICENSE](LICENSE)。
