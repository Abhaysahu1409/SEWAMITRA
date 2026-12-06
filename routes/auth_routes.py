from flask import Blueprint, render_template, request, redirect, url_for, session, flash, g, current_app
from auth import hash_password, verify_password, verify_csrf_token
from database import get_db
import hmac

auth_bp = Blueprint("auth", __name__)


def _redirect_for_role(role: str):
    if role == "worker":
        return redirect(url_for("main.worker_dashboard"))
    if role == "community":
        return redirect(url_for("main.community_page"))
    if role == "business":
        return redirect(url_for("main.businesses_page"))
    if role == "admin":
        return redirect(url_for("main.admin_dashboard"))
    return redirect(url_for("main.customer_dashboard"))


@auth_bp.route("/login", methods=["GET", "POST"])
def login_page():
    db = get_db()
    admin_exists = db.execute("SELECT COUNT(*) FROM users WHERE role = 'admin'").fetchone()[0] > 0
    if request.method == "POST":
        if not verify_csrf_token():
            flash("Invalid security token. Please try again.", "error")
            return redirect(url_for("auth.login_page"))

        email = (request.form.get("email") or "").strip().lower()
        password = request.form.get("password") or ""
        if not email or not password:
            flash("Email and password are required.", "error")
            return redirect(url_for("auth.login_page"))

        user = db.execute("SELECT * FROM users WHERE LOWER(email) = ?", (email,)).fetchone()
        if not user or not verify_password(password, user["password_hash"]):
            flash("Invalid email or password.", "error")
            return redirect(url_for("auth.login_page"))

        if not user["is_active"]:
            flash("Your account is currently suspended. Contact Safety & Support.", "error")
            return redirect(url_for("auth.login_page"))

        session.clear()
        session["user_id"] = user["id"]
        session["role"] = user["role"]
        flash(f"Welcome back, {user['full_name']}.", "success")
        next_url = request.args.get("next")
        if next_url and next_url.startswith("/"):
            return redirect(next_url)
        return _redirect_for_role(user["role"])

    return render_template("auth_customer.html", active_tab="login", admin_exists=admin_exists)


@auth_bp.route("/register/customer", methods=["GET", "POST"])
def register_customer():
    db = get_db()
    admin_exists = db.execute("SELECT COUNT(*) FROM users WHERE role = 'admin'").fetchone()[0] > 0
    if request.method == "POST":
        if not verify_csrf_token():
            flash("Security validation failed. Please reload and try again.", "error")
            return redirect(url_for("auth.register_customer"))

        full_name = (request.form.get("full_name") or "").strip()
        email = (request.form.get("email") or "").strip().lower()
        phone = (request.form.get("phone") or "").strip()
        password = request.form.get("password") or ""
        city = (request.form.get("city") or "Pune").strip()
        area = (request.form.get("area") or "").strip()
        address = (request.form.get("address") or "").strip()

        if len(full_name) < 2 or "@" not in email or len(phone) < 8 or len(password) < 6:
            flash("Please provide valid name, email, phone, and a password of at least 6 characters.", "error")
            return redirect(url_for("auth.register_customer"))

        if db.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            flash("An account with this email already exists.", "error")
            return redirect(url_for("auth.register_customer"))

        cur = db.cursor()
        cur.execute(
            "INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'customer', ?, ?)",
            (full_name, email, phone, hash_password(password), city, area),
        )
        uid = cur.lastrowid
        cur.execute(
            "INSERT INTO customer_profiles (user_id, address) VALUES (?, ?)",
            (uid, address or f"{area}, {city}"),
        )
        cur.execute("INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 500.0, 0.0)", (uid,))
        cur.execute(
            "INSERT INTO notifications (user_id, title, message, category, link_url) VALUES (?, ?, ?, 'System', '/dashboard/customer')",
            (uid, "Welcome to SEWAMITRA", "Your customer account is ready with ₹500 welcome cooperative credit."),
        )
        db.commit()

        session.clear()
        session["user_id"] = uid
        session["role"] = "customer"
        flash("Customer account created successfully.", "success")
        return redirect(url_for("main.customer_dashboard"))

    return render_template("auth_customer.html", active_tab="register", admin_exists=admin_exists)


@auth_bp.route("/register/worker", methods=["GET", "POST"])
def register_worker():
    db = get_db()
    if request.method == "POST":
        if not verify_csrf_token():
            flash("Security validation failed.", "error")
            return redirect(url_for("auth.register_worker"))

        full_name = (request.form.get("full_name") or "").strip()
        email = (request.form.get("email") or "").strip().lower()
        phone = (request.form.get("phone") or "").strip()
        password = request.form.get("password") or ""
        city = (request.form.get("city") or "Pune").strip()
        area = (request.form.get("area") or "").strip()
        primary_category = (request.form.get("primary_category") or "Electrician").strip()
        skills = (request.form.get("skills") or "").strip()
        experience_years = int(request.form.get("experience_years") or 1)
        hourly_rate = float(request.form.get("hourly_rate") or 300)
        bio = (request.form.get("bio") or "").strip()

        if len(full_name) < 2 or "@" not in email or len(password) < 6 or not skills:
            flash("Please complete all required worker profile fields.", "error")
            return redirect(url_for("auth.register_worker"))

        if db.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            flash("An account with this email already exists.", "error")
            return redirect(url_for("auth.register_worker"))

        cur = db.cursor()
        cur.execute(
            "INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'worker', ?, ?)",
            (full_name, email, phone, hash_password(password), city, area),
        )
        uid = cur.lastrowid
        cur.execute(
            """INSERT INTO worker_profiles (
                user_id, primary_category, skills, experience_years, bio, hourly_rate,
                availability_status, verification_status
            ) VALUES (?, ?, ?, ?, ?, ?, 'Available', 'Pending')""",
            (uid, primary_category, skills, max(0, experience_years), bio, max(100, hourly_rate)),
        )
        cur.execute(
            "INSERT INTO services (worker_id, category, title, description, base_price, price_unit, estimated_duration) VALUES (?, ?, ?, ?, ?, 'per visit', '1-2 hrs')",
            (uid, primary_category, f"{primary_category} Inspection & Service", bio or f"Independent {primary_category.lower()} services by {full_name}", max(100, hourly_rate)),
        )
        cur.execute("INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 0.0, 0.0)", (uid,))
        cur.execute(
            "INSERT INTO notifications (user_id, title, message, category, link_url) VALUES (?, ?, ?, 'Verification', '/dashboard/worker')",
            (uid, "Upload ID Verification", "Upload your Aadhaar or trade license from your dashboard to earn the Verified badge."),
        )
        db.commit()

        session.clear()
        session["user_id"] = uid
        session["role"] = "worker"
        flash("Independent Worker profile created! You set your own prices and availability.", "success")
        return redirect(url_for("main.worker_dashboard"))

    return render_template("auth_worker.html")


@auth_bp.route("/register/community", methods=["GET", "POST"])
def register_community():
    db = get_db()
    if request.method == "POST":
        if not verify_csrf_token():
            flash("Security validation failed.", "error")
            return redirect(url_for("auth.register_community"))

        org_name = (request.form.get("organization_name") or "").strip()
        org_type = (request.form.get("organization_type") or "Housing Society").strip()
        full_name = (request.form.get("full_name") or org_name).strip()
        email = (request.form.get("email") or "").strip().lower()
        phone = (request.form.get("phone") or "").strip()
        password = request.form.get("password") or ""
        city = (request.form.get("city") or "Pune").strip()
        area = (request.form.get("area") or "").strip()
        address = (request.form.get("address") or "").strip()
        member_count = int(request.form.get("member_count") or 50)
        reg_no = (request.form.get("registration_no") or "").strip()

        if len(org_name) < 2 or "@" not in email or len(password) < 6:
            flash("Please provide valid organization name, email, and password (min 6 chars).", "error")
            return redirect(url_for("auth.register_community"))

        if db.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            flash("An account with this email already exists.", "error")
            return redirect(url_for("auth.register_community"))

        cur = db.cursor()
        cur.execute(
            "INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'community', ?, ?)",
            (full_name, email, phone, hash_password(password), city, area),
        )
        uid = cur.lastrowid
        cur.execute(
            """INSERT INTO community_profiles (user_id, organization_name, organization_type, registration_no, member_count, address, coordinator_phone)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (uid, org_name, org_type, reg_no, max(1, member_count), address or f"{area}, {city}", phone),
        )
        cur.execute("INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 5000.0, 0.0)", (uid,))
        db.commit()

        session.clear()
        session["user_id"] = uid
        session["role"] = "community"
        flash("Community account registered! You can now post multi-worker group projects.", "success")
        return redirect(url_for("main.community_page"))

    return render_template("auth_community.html")


@auth_bp.route("/register/business", methods=["GET", "POST"])
def register_business():
    db = get_db()
    if request.method == "POST":
        if not verify_csrf_token():
            flash("Security validation failed.", "error")
            return redirect(url_for("auth.register_business"))

        business_name = (request.form.get("business_name") or "").strip()
        category = (request.form.get("category") or "Electrical & Hardware").strip()
        email = (request.form.get("email") or "").strip().lower()
        phone = (request.form.get("phone") or "").strip()
        password = request.form.get("password") or ""
        city = (request.form.get("city") or "Pune").strip()
        area = (request.form.get("area") or "").strip()
        address = (request.form.get("address") or "").strip()
        products_services = (request.form.get("products_services") or "").strip()
        description = (request.form.get("description") or "").strip()

        if len(business_name) < 2 or "@" not in email or len(password) < 6:
            flash("Please provide business name, email, and password (min 6 chars).", "error")
            return redirect(url_for("auth.register_business"))

        if db.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            flash("An account with this email already exists.", "error")
            return redirect(url_for("auth.register_business"))

        cur = db.cursor()
        cur.execute(
            "INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'business', ?, ?)",
            (business_name, email, phone, hash_password(password), city, area),
        )
        uid = cur.lastrowid
        cur.execute(
            """INSERT INTO business_profiles (user_id, business_name, category, description, address, city, phone, products_services)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (uid, business_name, category, description, address or f"{area}, {city}", city, phone, products_services),
        )
        cur.execute("INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 0.0, 0.0)", (uid,))
        db.commit()

        session.clear()
        session["user_id"] = uid
        session["role"] = "business"
        flash("Local Business partner listed in the SEWAMITRA Directory.", "success")
        return redirect(url_for("main.businesses_page"))

    return render_template("auth_business.html")


@auth_bp.route("/admin/setup", methods=["POST"])
def admin_setup():
    if not verify_csrf_token():
        flash("Security validation failed.", "error")
        return redirect(url_for("auth.login_page"))

    db = get_db()
    existing_admin = db.execute("SELECT id FROM users WHERE role = 'admin'").fetchone()
    if existing_admin:
        flash("An administrator account is already configured.", "error")
        return redirect(url_for("auth.login_page"))

    email = (request.form.get("email") or "").strip().lower()
    password = request.form.get("password") or ""
    full_name = (request.form.get("full_name") or "SEWAMITRA Cooperative Admin").strip()
    env_passcode = current_app.config.get("ADMIN_PASSCODE", "")
    if env_passcode:
        supplied = request.form.get("passcode") or ""
        if not hmac.compare_digest(supplied, env_passcode):
            flash("Invalid ADMIN_PASSCODE.", "error")
            return redirect(url_for("auth.login_page"))

    if "@" not in email or len(password) < 8:
        flash("Admin setup requires a valid email and password of at least 8 characters.", "error")
        return redirect(url_for("auth.login_page"))

    cur = db.cursor()
    cur.execute(
        "INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, '+91 90000 00000', ?, 'admin', 'Pune', 'HQ')",
        (full_name, email, hash_password(password)),
    )
    uid = cur.lastrowid
    cur.execute("INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 0.0, 0.0)", (uid,))
    db.commit()

    session.clear()
    session["user_id"] = uid
    session["role"] = "admin"
    flash("Cooperative Administrator account claimed and activated.", "success")
    return redirect(url_for("main.admin_dashboard"))


@auth_bp.route("/logout", methods=["POST", "GET"])
def logout():
    session.clear()
    flash("You have been signed out.", "info")
    return redirect(url_for("main.home"))
