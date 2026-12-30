# ✂ 剪刘海 3D（HairCutGame）

一款基于 **Three.js + Vite** 制作的物理操作类剪刘海小游戏：观察顾客比划的长度、设定参考虚线、在重力下操控剪刀稳住高度，一剪刀一剪刀修出整齐的刘海。

## 🎮 在线试玩

👉 **[点击直接开始游戏](https://wujin2hao.github.io/HairCutGame/)**  
部署地址：`https://wujin2hao.github.io/HairCutGame/`

## 🕹️ 操作说明

- **看比划**：观察顾客手势停留位置（停留最久且带轻微点头的才是真正想要的长度）
- **设虚线**：拖动红色参考虚线到你记住的高度，点击「✓ 确认」开始切割
- **剪刘海**：
  - 按住 `Space`（或点击/按住屏幕左下角「抬升」）：给剪刀向上推力对抗重力
  - 按 `J` 或点击画面（或点击「张开/合拢」）：闭合剪刀切断发丝
  - 按 `K`：快速跳过前两阶段直接进入切割
- **工具栏**：支持切换「3D 视角预览」、A（自动推进）/ B（每剪推进）模式、调试可视化与音效开关

## 🛠️ 本地开发与构建

```bash
npm install
npm run dev      # 启动本地开发服务器
npm test         # 运行单元测试
npm run build    # 构建生产包
```

> 本地试玩请运行 `npm run dev` 后通过终端输出的本地地址（如 http://localhost:5173/）打开，不要直接双击 `index.html`。Windows PowerShell 若因执行策略阻止 `npm`，可改用 `npm.cmd`。
>
> 每次推送到 `main` 分支都会通过 GitHub Actions 自动测试、构建并部署到 GitHub Pages。

## 📚 相关文档

- 设计文档：[Docs/GDD-剪刘海.md](Docs/GDD-剪刘海.md)
- 技术实现：[Docs/TechDoc-头发与剪刀实现.md](Docs/TechDoc-头发与剪刀实现.md)
- 历史 2D 原型：[Scene/](Scene/)
