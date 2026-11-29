# 术语表

本表只定义容易混淆、且会跨层出现的术语。实现细节归各枝文档。

## 1 产品能力与工具包

**产品能力（product capability）**：面向用户或模型的一类完整能力，例如 goal、todo、delegation、interaction。它是一个语义单位，不是权限单位。

**工具包（toolpack / capability pack）**：一个产品能力对应的工具打包单位，路径为 `tools/<pack>/<tool>/`。它拥有成员工具、共享提示段和提示变量，解决“哪些工具一起发布、共享配置、归谁维护”。

工具包不授予运行权限，也不决定工具能调用哪些服务。

## 2 工具权限面

**工具权限面（tool grants）**：工具在执行期可以访问的那部分受控接口。工具在 `registry.json` 里用 `requires` 声明标签，例如 `goal.manage`；装配节点只把匹配的 facade 放进 `exec.capabilities[tag]`。

它解决“这个工具被允许调用什么”，是运行时授权与依赖边界。一个工具包里的多个工具可以声明不同权限；不同工具包也可以声明同一权限。

**权限标签（grant tag）**：形如 `<domain>.<verb>` 的字符串，例如 `goal.manage`、`delegation.send`。标签是稳定契约，工具不得据标签推断服务对象的内部形状。

## 3 运行槽位

**运行槽位（runtime slots）**：启动时装配、按实例 id 查找的进程外资源句柄，目前包括 proxy 与 channel manager。槽位由 `createRuntimeSlots()` 构造，工具经 `exec.capabilities.proxy(id)`、`exec.capabilities.channels` 访问。

槽位不是权限标签，也不属于工具包。

## 4 历史字段名

`exec.capabilities` 是统一装配袋的字段名，同时承载运行槽位与本次调用获授的权限 facade。字段名保留不改；阅读时按“装配袋”理解，不要把它等同于工具权限面。

**能力面**是旧称，现统一为“工具权限面”。历史文档保留原词，活跃契约文档不再使用。
