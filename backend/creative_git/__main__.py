import argparse

import uvicorn

from .app import create_app
from .settings import Settings

parser = argparse.ArgumentParser(prog="creative_git")
parser.add_argument("--port", type=int, default=8000)
args = parser.parse_args()
uvicorn.run(create_app(Settings.from_env()), host="127.0.0.1", port=args.port)
