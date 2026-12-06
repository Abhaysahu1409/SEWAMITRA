import os
import secrets
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent


class Config:
    SECRET_KEY = os.environ.get("SESSION_SECRET") or secrets.token_hex(32)
    DATABASE_PATH = os.environ.get("DATABASE_PATH") or str(BASE_DIR / "sewamitra.db")
    UPLOAD_FOLDER = str(BASE_DIR / "static" / "uploads")
    MAX_CONTENT_LENGTH = 4 * 1024 * 1024  # 4 MB upload limit
    ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg", "webp", "pdf"}
    RAZORPAY_TEST_KEY_ID = os.environ.get("RAZORPAY_TEST_KEY_ID", "rzp_test_sewamitra_demo")
    RAZORPAY_TEST_KEY_SECRET = os.environ.get("RAZORPAY_TEST_KEY_SECRET", "")
    GOOGLE_MAPS_API_KEY = os.environ.get("GOOGLE_MAPS_API_KEY", "")
    ADMIN_PASSCODE = os.environ.get("ADMIN_PASSCODE", "")
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"
