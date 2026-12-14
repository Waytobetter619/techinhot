# 私有知识库与监测模型

此目录为 Linux AMD64、独立 Docker 引擎和 Mac 中继提供可选配置。普通站点不需要启动这组服务。不要把私钥、服务配置、运行时目录或模型凭据放入构建上下文。

## 知识服务器

- 使用 [WeKnora v0.9.1](https://github.com/Tencent/WeKnora/releases/tag/v0.9.1) 的配置和镜像。按 images.lock 的清单获取平台镜像，验证镜像摘要后用第一列的本地名称标记。官方配置文件 config/config.yaml 复制为部署目录的 config.yaml。独立目录使用 /srv/plan-data/weknora，按实际挂载调整 run.sh 与单元文件。不要复用其他业务的数据库或容器网络。
- 在配置文件 /etc/techin-wk-mount 中写入 DATA_UUID，使用实际数据卷的 UUID。配置只允许管理员读取的 .env，分别生成 DB_PASSWORD、REDIS_PASSWORD、JWT_SECRET、SYSTEM_AES_KEY（16 个随机字节转 32 位十六进制）、SYSTEM_SIGNING_KEY。不要在更新时重新生成。为 Redis 准备同目录的 redis.conf，监听 127.0.0.1，开启 appendonly，requirepass 与 REDIS_PASSWORD 一致，仅允许服务进程与管理员读取。初次引导可暂设 DISABLE_REGISTRATION=false，创建管理员后关闭注册并更新 app 服务。
- 所有容器共享独立的无外网网络命名空间。bridge.py 只桥接固定的回环服务，进入命名空间后降权。服务仅从宿主回环访问，18780 为 API，18781 为管理端，18792 为模型反向中继。WeKnora 模型地址为 http://127.0.0.1:11440/v1 和 http://127.0.0.1:11441/v1。不要为此将 Docker 套接字挂入知识服务。独立外网抓取保持禁用。
- 本地嵌入服务使用 [BGE-small-zh-v1.5 的 ONNX 转换](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/75c43b069aac4d136ba6bc1122f995fedcfd2781)。将 onnx/model.onnx、tokenizer.json 和 embed.py 放到 embed/，将兼容 Python 3.8 的 numpy 1.24.4、onnxruntime 1.16.3、tokenizers 0.15.2 及依赖放入 embed/lib。该目录通过只读绑定挂入独立服务，须允许降权后的用户读取。使用 512 维向量，单条最多 512 tokens。部署 techin-wk.service 与 techin-wk-link@.service，启动前确认 Docker 包装命令、专用引擎名和挂载点与目标服务器一致。
- 备份 PostgreSQL 数据库、files/、运行配置与加密密钥。更换 net 容器时须同步重建此服务组的网络依赖，并重启三个 link 实例。检查本地 /health、真实知识检索、向量维度以及原有服务。

## 机间连接与隔离

登录中继的两个独立 SSH 客户端使用不同的限权密钥，固定主机身份，禁止交互登录与代理转发。知识端在中继机回环建立 28780（API）、28781（管理端）本地转发，业务端将回环 18780 反向转至中继机 28780。二者各自的回环 18792 反向转至指定内网模型。仅允许固定监听地址和转发目标。登录后自动连接，休眠或离线时跨机功能暂停。最后一段到模型的 HTTP 依赖受信任的内网，推荐在模型侧启用 TLS。

在业务机安装 techinhot-private@.socket 和对应 service 单元。为 /etc/techinhot-private-model、/etc/techinhot-private-knowledge 分别配置 ENDPOINT=127.0.0.1:18792 和 ENDPOINT=127.0.0.1:18780。宿主目录只供管理员访问，按容器实际组设置 SocketGroup。启用 model 与 knowledge 两个 socket 实例，将 /opt/techinhot/relay-sockets 只读挂载到 **worker** 的 /run/techinhot-private。只挂载套接字目录，不共享宿主文件系统。无需开启 ALLOW_PRIVATE_NETWORK_FETCH。

- 为知识库创建仅有 retrieve、限指定库的空间密钥，取创建时返回的 token，不使用列表中的掩码。API 与 Worker 的 WEKNORA_TEAM_BINDINGS 按团队 UUID 绑定，origin 填 relay，另填写 kb 和 key。已有 HTTPS 绑定继续使用公共地址校验。
- Worker 单独配置 MONITOR_RELAY_MODEL 和 MONITOR_RELAY_KEY。只在监测意图与个人来源规则提取中选择本地模型，使用原有回执、断路和团队预算检查。中继不可用时回到规则识别，不把私人需求自动转发给其他供应商。原有报告、公开采集模型不变。
- 按提供方限制配置 TEAM_MODEL_TOKEN_CEILINGS 中的 monitor-relay/模型名 和 weknora/。非计量检索会保留配置的整笔上界。未绑定团队无法使用知识库，检索连接不会自动把个人订阅或团队报告上传到 WeKnora。
