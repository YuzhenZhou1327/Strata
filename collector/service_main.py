# PyInstaller 打包入口：以包成员方式导入 src.service（相对导入需要包上下文）。
# 用法：开发时在 collector/ 目录运行 python service_main.py；API 地址取 API_BASE，
# 默认 http://127.0.0.1:3001（桌面版由 Electron 主进程注入 API_BASE 与 COLLECTOR_PORT）。
# 打包：PyInstaller --name strata-collector。
from src.service import main

main()
