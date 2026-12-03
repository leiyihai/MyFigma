"""MyFigma 本机智能抠图助手。

只在本机回环提供智能抠图：插件把 PNG/JPEG 字节 POST 给助手，助手返回透明 PNG
或可区分的跳过/失败原因。算法移植自 ArtistToolkit（见 matting_core 的来源说明）。

约定：监听 127.0.0.1，Bearer 令牌配对，不下载模型、不开放任意文件读写。
"""

PROTOCOL = 1
VERSION = "1.0.0"
MODEL_NAME = "isnet"
