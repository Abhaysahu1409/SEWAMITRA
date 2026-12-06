import os
from pathlib import Path
from flask import Flask, g, session, send_from_directory, get_flashed_messages
from config import Config
from database import get_db, close_db, init_db
from auth import get_csrf_token
from routes import main_bp, auth_bp, api_bp

try:
    from flask_socketio import SocketIO, emit, join_room
    HAS_SOCKETIO = True
except ImportError:
    HAS_SOCKETIO = False


def create_app() -> Flask:
    app = Flask(__name__, template_folder="templates", static_folder="static")
    app.config.from_object(Config)

    Path(app.config["UPLOAD_FOLDER"]).mkdir(parents=True, exist_ok=True)
    init_db(app.config["DATABASE_PATH"])

    @app.before_request
    def load_current_user():
        g.current_user = None
        g.unread_notifications = 0
        uid = session.get("user_id")
        if uid:
            db = get_db()
            user = db.execute(
                "SELECT id, full_name, email, phone, role, city, area, avatar_url, is_active, created_at FROM users WHERE id = ?",
                (uid,),
            ).fetchone()
            if user and user["is_active"]:
                g.current_user = dict(user)
                g.unread_notifications = db.execute(
                    "SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0", (uid,)
                ).fetchone()[0]
            else:
                session.clear()

    @app.context_processor
    def inject_globals():
        return {
            "current_user": g.get("current_user"),
            "unread_notifications": g.get("unread_notifications", 0),
            "csrf_token": get_csrf_token(),
            "flash_messages": get_flashed_messages(with_categories=True),
        }

    app.teardown_appcontext(close_db)

    @app.route("/src/assets/<path:filename>")
    def serve_assets(filename):
        return send_from_directory(os.path.join(app.root_path, "src", "assets"), filename)

    app.register_blueprint(main_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(api_bp)

    return app


app = create_app()

if HAS_SOCKETIO:
    socketio = SocketIO(app, cors_allowed_origins="*")

    @socketio.on("join_chat")
    def on_join(data):
        room = str(data.get("room", ""))
        if room:
            join_room(room)

    @socketio.on("send_chat")
    def on_chat(data):
        room = str(data.get("room", ""))
        if room:
            emit("receive_chat", data, to=room)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    if HAS_SOCKETIO:
        socketio.run(app, host="0.0.0.0", port=port, debug=True)
    else:
        app.run(host="0.0.0.0", port=port, debug=True)
