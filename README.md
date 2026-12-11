# 海盐记账

手机端优先的赚钱可视化与收入项目管理网页。站点代码不含真实账单；账单解析、配置和收入数据均保存在浏览器 IndexedDB。

## 在线使用

GitHub Pages：<https://zhishimocha.github.io/sea-salt-diary/>

`main` 分支是项目的唯一主源码。每次推送到 `main` 后，GitHub Actions 会自动发布 `dist/`。

## 本地预览

在项目目录运行静态文件服务器并打开 `dist/index.html` 对应地址即可。

## 数据安全

- 不含登录、云同步或第三方数据上传。
- 导入 `.xls`、`.xlsx`、`.csv` 时在浏览器本地解析。
- 换设备或清除浏览器数据前，请在设置中导出完整备份。
- 从旧网址迁移到 GitHub Pages 时，请先在旧网址导出完整备份，再在新网址导入。
