# PyInstaller 打包入口：以包成员方式导入 src.service（相对导入需要包上下文）。
# 用法：python service_main.py（开发）或 PyInstaller --name strata-collector（打包）。
from src.service import main

main()
