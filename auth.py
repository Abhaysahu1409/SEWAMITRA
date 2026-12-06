import hashlib
import hmac
import os
import secrets
from functools import wraps
from flask import session, redirect, url_for, request, jsonify, g


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt, expected_hex = stored_hash.split("$", 2)
        if scheme != "scrypt":
            return False
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=32)
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def get_csrf_token() -> str:
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)
    return session["csrf_token"]


def verify_csrf_token() -> bool:
    token = (
        request.form.get("csrf_token")
        or request.headers.get("X-CSRF-Token")
        or (request.get_json(silent=True) or {}).get("csrf_token")
    )
    expected = session.get("csrf_token")
    if not expected or not token:
        return False
    return hmac.compare_digest(str(token), str(expected))


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not g.get("current_user"):
            if request.path.startswith("/api/"):
                return jsonify({"error": "Authentication required."}), 401
            return redirect(url_for("auth.login_page", next=request.path))
        return fn(*args, **kwargs)

    return wrapper


def role_required(*allowed_roles):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = g.get("current_user")
            if not user:
                if request.path.startswith("/api/"):
                    return jsonify({"error": "Authentication required."}), 401
                return redirect(url_for("auth.login_page", next=request.path))
            if user["role"] not in allowed_roles:
                if request.path.startswith("/api/"):
                    return jsonify({"error": "Access denied for your role."}), 403
                return redirect(url_for("main.dashboard_redirect"))
            return fn(*args, **kwargs)

        return wrapper

    return decorator


def allowed_file(filename: str, allowed_exts: set) -> bool:
    return "." in filename and filename.rsplit(".", 1)[1].lower() in allowed_exts
