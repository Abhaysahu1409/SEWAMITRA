import os
import secrets
import uuid
from pathlib import Path
from flask import Blueprint, request, jsonify, g, current_app
from werkzeug.utils import secure_filename
from auth import login_required, role_required, verify_csrf_token, allowed_file
from database import get_db

try:
    from google import genai
    from google.genai import types as genai_types
except ImportError:
    genai = None
    genai_types = None

api_bp = Blueprint("api", __name__, url_prefix="/api")


def _notify(db, user_id: int, title: str, message: str, category: str = "System", link_url: str = "/notifications"):
    db.execute(
        "INSERT INTO notifications (user_id, title, message, category, link_url) VALUES (?, ?, ?, ?, ?)",
        (user_id, title, message, category, link_url),
    )


@api_bp.route("/workers", methods=["GET"])
def api_search_workers():
    db = get_db()
    q = (request.args.get("q") or "").strip().lower()
    category = (request.args.get("category") or "").strip()
    location = (request.args.get("location") or "").strip().lower()

    sql = """
        SELECT u.id, u.full_name, u.city, u.area, u.avatar_url,
               wp.primary_category, wp.skills, wp.experience_years, wp.hourly_rate,
               wp.availability_status, wp.verification_status, wp.avg_rating, wp.total_reviews, wp.completed_jobs
        FROM users u
        JOIN worker_profiles wp ON wp.user_id = u.id
        WHERE u.role = 'worker' AND u.is_active = 1
    """
    params = []
    if category:
        sql += " AND wp.primary_category = ?"
        params.append(category)
    if location:
        sql += " AND (LOWER(u.area) LIKE ? OR LOWER(u.city) LIKE ?)"
        params.extend([f"%{location}%", f"%{location}%"])
    if q:
        sql += " AND (LOWER(u.full_name) LIKE ? OR LOWER(wp.skills) LIKE ? OR LOWER(wp.primary_category) LIKE ?)"
        params.extend([f"%{q}%", f"%{q}%", f"%{q}%"])
    sql += " ORDER BY wp.verification_status = 'Verified' DESC, wp.avg_rating DESC"
    rows = [dict(r) for r in db.execute(sql, params).fetchall()]
    return jsonify({"workers": rows})


@api_bp.route("/worker/availability", methods=["POST"])
@role_required("worker")
def api_worker_availability():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    status = data.get("availability_status")
    if status not in ("Available", "Busy", "Offline"):
        return jsonify({"error": "Invalid availability status"}), 400
    db = get_db()
    db.execute("UPDATE worker_profiles SET availability_status = ? WHERE user_id = ?", (status, g.current_user["id"]))
    db.commit()
    return jsonify({"ok": True, "availability_status": status})


@api_bp.route("/worker/services", methods=["POST"])
@role_required("worker")
def api_worker_add_service():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    title = (data.get("title") or "").strip()
    category = (data.get("category") or "Electrician").strip()
    description = (data.get("description") or "").strip()
    price_unit = (data.get("price_unit") or "per visit").strip()
    estimated_duration = (data.get("estimated_duration") or "1-2 hrs").strip()
    try:
        base_price = float(data.get("base_price") or 0)
    except ValueError:
        return jsonify({"error": "Valid price is required"}), 400

    if len(title) < 3 or base_price <= 0:
        return jsonify({"error": "Service title and positive price are required"}), 400

    db = get_db()
    cur = db.cursor()
    cur.execute(
        """INSERT INTO services (worker_id, category, title, description, base_price, price_unit, estimated_duration)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (g.current_user["id"], category, title, description, base_price, price_unit, estimated_duration),
    )
    db.commit()
    return jsonify({"ok": True, "service_id": cur.lastrowid})


@api_bp.route("/worker/services/<int:service_id>/delete", methods=["POST"])
@role_required("worker")
def api_worker_delete_service(service_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    db = get_db()
    db.execute("DELETE FROM services WHERE id = ? AND worker_id = ?", (service_id, g.current_user["id"]))
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/worker/verification", methods=["POST"])
@role_required("worker")
def api_worker_upload_doc():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    doc_type = (request.form.get("doc_type") or "Aadhaar Card").strip()
    doc_number = (request.form.get("doc_number") or "").strip()
    masked = ("XXXX-XXXX-" + doc_number[-4:]) if len(doc_number) >= 4 else "XXXX-XXXX-0000"

    saved_path = "/src/assets/images/worker_electrician_1796478970423.jpg"
    file = request.files.get("document")
    if file and file.filename:
        if not allowed_file(file.filename, current_app.config["ALLOWED_EXTENSIONS"]):
            return jsonify({"error": "Allowed file types: PNG, JPG, WEBP, PDF"}), 400
        upload_dir = Path(current_app.config["UPLOAD_FOLDER"]).resolve()
        upload_dir.mkdir(parents=True, exist_ok=True)
        ext = secure_filename(file.filename).rsplit(".", 1)[1].lower()
        fname = f"doc_{g.current_user['id']}_{uuid.uuid4().hex[:8]}.{ext}"
        target = (upload_dir / fname).resolve()
        if not str(target).startswith(str(upload_dir) + os.sep):
            return jsonify({"error": "Invalid upload path"}), 400
        file.save(str(target))
        saved_path = f"/static/uploads/{fname}"

    db = get_db()
    db.execute(
        "INSERT INTO verification_documents (worker_id, doc_type, doc_number_masked, file_path, status) VALUES (?, ?, ?, ?, 'Pending')",
        (g.current_user["id"], doc_type, masked, saved_path),
    )
    db.execute("UPDATE worker_profiles SET verification_status = 'Under Review' WHERE user_id = ?", (g.current_user["id"],))
    db.commit()
    return jsonify({"ok": True, "status": "Under Review"})


@api_bp.route("/bookings", methods=["POST"])
@login_required
def api_create_booking():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        worker_id = int(data.get("worker_id") or 0)
        proposed_budget = float(data.get("proposed_budget") or 0)
    except ValueError:
        return jsonify({"error": "Invalid worker or budget"}), 400

    service_id = data.get("service_id")
    service_title = (data.get("service_title") or "").strip()
    description = (data.get("description") or "").strip()
    scheduled_date = (data.get("scheduled_date") or "").strip()
    scheduled_time = (data.get("scheduled_time") or "10:00 AM").strip()
    address = (data.get("address") or "").strip()
    negotiation_note = (data.get("negotiation_note") or "").strip()

    if not worker_id or not service_title or not description or not scheduled_date or not address or proposed_budget <= 0:
        return jsonify({"error": "Please fill all booking details and proposed budget."}), 400

    db = get_db()
    worker = db.execute(
        "SELECT u.id, u.full_name, wp.primary_category FROM users u JOIN worker_profiles wp ON wp.user_id = u.id WHERE u.id = ?",
        (worker_id,),
    ).fetchone()
    if not worker:
        return jsonify({"error": "Worker not found."}), 404

    code = f"SM-2026-{secrets.randbelow(900) + 100}"
    cur = db.cursor()
    cur.execute(
        """INSERT INTO bookings (
            booking_code, customer_id, worker_id, service_id, category, service_title,
            description, scheduled_date, scheduled_time, address, proposed_budget, agreed_price, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Requested')""",
        (
            code,
            g.current_user["id"],
            worker_id,
            int(service_id) if service_id else None,
            worker["primary_category"],
            service_title,
            description,
            scheduled_date,
            scheduled_time,
            address,
            proposed_budget,
            proposed_budget,
        ),
    )
    bid = cur.lastrowid
    opening_msg = (
        f"Initial offer of ₹{int(proposed_budget)} for {service_title}: {negotiation_note}"
        if negotiation_note
        else f"Initial booking request for {service_title}."
    )
    cur.execute(
        "INSERT INTO quotations (booking_id, sender_id, sender_role, amount, message, status) VALUES (?, ?, ?, ?, ?, 'Pending')",
        (bid, g.current_user["id"], g.current_user["role"], proposed_budget, opening_msg),
    )
    _notify(
        db,
        worker_id,
        f"New Job Request {code}",
        f"{g.current_user['full_name']} proposed ₹{int(proposed_budget)} for '{service_title}'.",
        "Booking",
        f"/bookings?id={bid}",
    )
    db.commit()
    return jsonify({"ok": True, "booking_id": bid, "booking_code": code})


@api_bp.route("/bookings/<int:booking_id>/quote", methods=["POST"])
@login_required
def api_send_quotation(booking_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        amount = float(data.get("amount") or 0)
    except ValueError:
        return jsonify({"error": "Invalid quotation amount"}), 400
    message = (data.get("message") or "").strip()
    if amount <= 0 or not message:
        return jsonify({"error": "Enter a valid amount and note."}), 400

    db = get_db()
    booking = db.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
    if not booking or g.current_user["id"] not in (booking["customer_id"], booking["worker_id"]):
        return jsonify({"error": "Booking access denied."}), 403

    new_status = "Quoted" if g.current_user["id"] == booking["worker_id"] else "Negotiating"
    db.execute("UPDATE quotations SET status = 'Countered' WHERE booking_id = ? AND status = 'Pending'", (booking_id,))
    db.execute(
        "INSERT INTO quotations (booking_id, sender_id, sender_role, amount, message, status) VALUES (?, ?, ?, ?, ?, 'Pending')",
        (booking_id, g.current_user["id"], g.current_user["role"], amount, message),
    )
    db.execute(
        "UPDATE bookings SET agreed_price = ?, status = ?, updated_at = datetime('now') WHERE id = ?",
        (amount, new_status, booking_id),
    )
    target_uid = booking["customer_id"] if g.current_user["id"] == booking["worker_id"] else booking["worker_id"]
    _notify(
        db,
        target_uid,
        f"Quotation on {booking['booking_code']}",
        f"{g.current_user['full_name']} sent an offer of ₹{int(amount)}: {message[:80]}",
        "Quotation",
        f"/bookings?id={booking_id}",
    )
    db.commit()
    return jsonify({"ok": True, "status": new_status, "agreed_price": amount})


@api_bp.route("/bookings/<int:booking_id>/status", methods=["POST"])
@login_required
def api_update_booking_status(booking_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    action = (data.get("action") or "").strip()
    db = get_db()
    booking = db.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
    if not booking or g.current_user["id"] not in (booking["customer_id"], booking["worker_id"]):
        return jsonify({"error": "Booking access denied."}), 403

    uid = g.current_user["id"]
    if action == "accept_quote":
        latest_q = db.execute("SELECT * FROM quotations WHERE booking_id = ? ORDER BY id DESC LIMIT 1", (booking_id,)).fetchone()
        agreed = latest_q["amount"] if latest_q else (booking["agreed_price"] or booking["proposed_budget"])
        db.execute("UPDATE quotations SET status = 'Accepted' WHERE booking_id = ? AND status = 'Pending'", (booking_id,))
        db.execute("UPDATE bookings SET status = 'Accepted', agreed_price = ?, updated_at = datetime('now') WHERE id = ?", (agreed, booking_id))
        other = booking["customer_id"] if uid == booking["worker_id"] else booking["worker_id"]
        _notify(db, other, f"Quote Accepted ({booking['booking_code']})", f"Price finalized at ₹{int(agreed)}.", "Booking", f"/bookings?id={booking_id}")
    elif action == "start_job" and uid == booking["worker_id"]:
        db.execute("UPDATE bookings SET status = 'In Progress', updated_at = datetime('now') WHERE id = ?", (booking_id,))
        _notify(db, booking["customer_id"], f"Work Started ({booking['booking_code']})", "Your worker has started the scheduled job.", "Booking", f"/bookings?id={booking_id}")
    elif action == "complete_job" and uid == booking["worker_id"]:
        db.execute("UPDATE bookings SET status = 'Completed', updated_at = datetime('now') WHERE id = ?", (booking_id,))
        db.execute("UPDATE worker_profiles SET completed_jobs = completed_jobs + 1 WHERE user_id = ?", (uid,))
        _notify(db, booking["customer_id"], f"Job Completed ({booking['booking_code']})", "Please review the work and complete payment.", "Booking", f"/bookings?id={booking_id}")
    elif action == "cancel":
        db.execute("UPDATE bookings SET status = 'Cancelled', updated_at = datetime('now') WHERE id = ?", (booking_id,))
        other = booking["customer_id"] if uid == booking["worker_id"] else booking["worker_id"]
        _notify(db, other, f"Booking Cancelled ({booking['booking_code']})", f"Cancelled by {g.current_user['full_name']}.", "Booking", f"/bookings?id={booking_id}")
    else:
        return jsonify({"error": "Invalid action for your role"}), 400

    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/bookings/<int:booking_id>/pay", methods=["POST"])
@login_required
def api_pay_booking(booking_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    method = (data.get("method") or "wallet").strip()

    db = get_db()
    booking = db.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
    if not booking or booking["customer_id"] != g.current_user["id"]:
        return jsonify({"error": "Only the booking customer can pay."}), 403
    if booking["payment_status"] in ("Paid", "Razorpay Test Paid"):
        return jsonify({"error": "Booking is already paid."}), 400

    amount = float(booking["agreed_price"] or booking["proposed_budget"])
    cust_wallet = db.execute("SELECT * FROM wallet WHERE user_id = ?", (booking["customer_id"],)).fetchone()
    worker_wallet = db.execute("SELECT * FROM wallet WHERE user_id = ?", (booking["worker_id"],)).fetchone()

    if method == "wallet":
        if cust_wallet["balance"] < amount:
            return jsonify({"error": "Insufficient wallet balance. Add test funds in Digital Wallet or use Razorpay Test Mode."}), 400
        ref = f"WAL-{secrets.token_hex(4).upper()}"
        db.execute("UPDATE wallet SET balance = balance - ?, updated_at = datetime('now') WHERE id = ?", (amount, cust_wallet["id"]))
        db.execute(
            "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, 'Debit', ?, ?, ?)",
            (cust_wallet["id"], booking["customer_id"], booking_id, amount, f"Paid Booking {booking['booking_code']}", ref),
        )
        pay_status = "Paid"
        pay_method = "Wallet"
        rzp_order = ""
    elif method == "razorpay_test":
        rzp_order = f"order_test_{secrets.token_hex(6)}"
        ref = f"RZP-TEST-{secrets.token_hex(4).upper()}"
        db.execute(
            "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id, status) VALUES (?, ?, ?, 'Razorpay Test', ?, ?, ?, 'Test Mode')",
            (cust_wallet["id"], booking["customer_id"], booking_id, amount, f"Razorpay Test Checkout for {booking['booking_code']} (Simulated Test Mode)", ref),
        )
        pay_status = "Razorpay Test Paid"
        pay_method = "Razorpay (Test Mode)"
    else:
        return jsonify({"error": "Unsupported payment method"}), 400

    db.execute("UPDATE wallet SET balance = balance + ?, updated_at = datetime('now') WHERE id = ?", (amount, worker_wallet["id"]))
    db.execute(
        "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, 'Credit', ?, ?, ?)",
        (worker_wallet["id"], booking["worker_id"], booking_id, amount, f"100% Direct Payout for {booking['booking_code']}", f"PAY-{secrets.token_hex(4).upper()}"),
    )
    db.execute(
        "UPDATE bookings SET status = 'Paid', payment_status = ?, payment_method = ?, razorpay_order_id = ?, updated_at = datetime('now') WHERE id = ?",
        (pay_status, pay_method, rzp_order, booking_id),
    )
    _notify(
        db,
        booking["worker_id"],
        f"Payment Received ({booking['booking_code']})",
        f"₹{int(amount)} credited via {pay_method}.",
        "Payment",
        "/wallet",
    )
    db.commit()
    return jsonify({"ok": True, "payment_status": pay_status, "reference": ref})


@api_bp.route("/wallet/add-test-funds", methods=["POST"])
@login_required
def api_wallet_add_funds():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        amount = float(data.get("amount") or 0)
    except ValueError:
        return jsonify({"error": "Invalid amount"}), 400
    if amount < 50 or amount > 25000:
        return jsonify({"error": "Enter an amount between ₹50 and ₹25,000"}), 400

    db = get_db()
    w = db.execute("SELECT * FROM wallet WHERE user_id = ?", (g.current_user["id"],)).fetchone()
    ref = f"RZP-TOPUP-{secrets.token_hex(4).upper()}"
    db.execute("UPDATE wallet SET balance = balance + ?, updated_at = datetime('now') WHERE id = ?", (amount, w["id"]))
    db.execute(
        "INSERT INTO transactions (wallet_id, user_id, tx_type, amount, description, reference_id, status) VALUES (?, ?, 'Razorpay Test', ?, ?, ?, 'Test Mode')",
        (w["id"], g.current_user["id"], amount, "Wallet Top-up via Razorpay Test Mode", ref),
    )
    db.commit()
    return jsonify({"ok": True, "new_balance": w["balance"] + amount, "reference": ref})


@api_bp.route("/wallet/withdraw", methods=["POST"])
@login_required
def api_wallet_withdraw():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        amount = float(data.get("amount") or 0)
    except ValueError:
        return jsonify({"error": "Invalid amount"}), 400
    db = get_db()
    w = db.execute("SELECT * FROM wallet WHERE user_id = ?", (g.current_user["id"],)).fetchone()
    if amount <= 0 or amount > w["balance"]:
        return jsonify({"error": "Insufficient wallet balance for payout."}), 400
    ref = f"PAYOUT-{secrets.token_hex(4).upper()}"
    db.execute("UPDATE wallet SET balance = balance - ?, updated_at = datetime('now') WHERE id = ?", (amount, w["id"]))
    db.execute(
        "INSERT INTO transactions (wallet_id, user_id, tx_type, amount, description, reference_id) VALUES (?, ?, 'Payout', ?, ?, ?)",
        (w["id"], g.current_user["id"], amount, "Bank / UPI Payout Request (Demo)", ref),
    )
    db.commit()
    return jsonify({"ok": True, "new_balance": w["balance"] - amount})


@api_bp.route("/messages", methods=["POST"])
@login_required
def api_send_message():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        receiver_id = int(data.get("receiver_id") or 0)
    except ValueError:
        return jsonify({"error": "Invalid recipient"}), 400
    content = (data.get("content") or "").strip()
    if not receiver_id or not content:
        return jsonify({"error": "Message cannot be empty"}), 400

    db = get_db()
    db.execute(
        "INSERT INTO messages (sender_id, receiver_id, content) VALUES (?, ?, ?)",
        (g.current_user["id"], receiver_id, content),
    )
    _notify(db, receiver_id, f"New Message from {g.current_user['full_name']}", content[:80], "Message", f"/messages?with={g.current_user['id']}")
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/reviews", methods=["POST"])
@login_required
def api_submit_review():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        booking_id = int(data.get("booking_id") or 0)
        rating = int(data.get("rating") or 5)
    except ValueError:
        return jsonify({"error": "Invalid booking or rating"}), 400
    comment = (data.get("comment") or "").strip()
    if rating < 1 or rating > 5 or len(comment) < 5:
        return jsonify({"error": "Provide a 1-5 rating and a brief review comment."}), 400

    db = get_db()
    booking = db.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
    uid = g.current_user["id"]
    if not booking or uid not in (booking["customer_id"], booking["worker_id"]):
        return jsonify({"error": "Booking access denied."}), 403

    reviewee_id = booking["worker_id"] if uid == booking["customer_id"] else booking["customer_id"]
    db.execute(
        "INSERT INTO reviews (booking_id, reviewer_id, reviewee_id, reviewer_role, rating, comment) VALUES (?, ?, ?, ?, ?, ?)",
        (booking_id, uid, reviewee_id, g.current_user["role"], rating, comment),
    )
    if reviewee_id == booking["worker_id"]:
        agg = db.execute("SELECT AVG(rating) AS avg_r, COUNT(*) AS cnt FROM reviews WHERE reviewee_id = ?", (reviewee_id,)).fetchone()
        db.execute(
            "UPDATE worker_profiles SET avg_rating = ?, total_reviews = ? WHERE user_id = ?",
            (round(agg["avg_r"] or 5.0, 1), agg["cnt"], reviewee_id),
        )
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/community/jobs", methods=["POST"])
@role_required("community", "admin")
def api_create_community_job():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    title = (data.get("title") or "").strip()
    category = (data.get("category") or "Electrician").strip()
    description = (data.get("description") or "").strip()
    location = (data.get("location") or "").strip()
    deadline_date = (data.get("deadline_date") or "2026-12-30").strip()
    try:
        workers_needed = int(data.get("workers_needed") or 2)
        budget_total = float(data.get("budget_total") or 5000)
    except ValueError:
        return jsonify({"error": "Invalid workers count or budget"}), 400

    if len(title) < 4 or not description or not location:
        return jsonify({"error": "Provide project title, description, and location."}), 400

    db = get_db()
    cur = db.cursor()
    cur.execute(
        """INSERT INTO community_jobs (
            community_id, title, category, description, location, workers_needed, budget_total, deadline_date, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Recruiting')""",
        (g.current_user["id"], title, category, description, location, max(1, workers_needed), max(500, budget_total), deadline_date),
    )
    db.commit()
    return jsonify({"ok": True, "job_id": cur.lastrowid})


@api_bp.route("/community/jobs/<int:job_id>/apply", methods=["POST"])
@role_required("worker")
def api_apply_community_job(job_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        proposed_rate = float(data.get("proposed_rate") or 1500)
    except ValueError:
        proposed_rate = 1500
    note = (data.get("note") or "Interested in joining this community project.").strip()

    db = get_db()
    job = db.execute("SELECT * FROM community_jobs WHERE id = ?", (job_id,)).fetchone()
    if not job:
        return jsonify({"error": "Project not found"}), 404
    db.execute(
        """INSERT OR REPLACE INTO community_job_assignments (community_job_id, worker_id, proposed_rate, note, status)
           VALUES (?, ?, ?, ?, 'Applied')""",
        (job_id, g.current_user["id"], proposed_rate, note),
    )
    _notify(db, job["community_id"], "New Worker Application", f"{g.current_user['full_name']} applied for '{job['title']}'.", "Community", "/community")
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/community/assignments/<int:assignment_id>/assign", methods=["POST"])
@role_required("community", "admin")
def api_assign_community_worker(assignment_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    db = get_db()
    assign = db.execute("SELECT * FROM community_job_assignments WHERE id = ?", (assignment_id,)).fetchone()
    if not assign:
        return jsonify({"error": "Assignment not found"}), 404
    db.execute("UPDATE community_job_assignments SET status = 'Assigned' WHERE id = ?", (assignment_id,))
    cnt = db.execute(
        "SELECT COUNT(*) FROM community_job_assignments WHERE community_job_id = ? AND status IN ('Assigned', 'Completed')",
        (assign["community_job_id"],),
    ).fetchone()[0]
    db.execute("UPDATE community_jobs SET workers_assigned = ?, status = 'In Progress' WHERE id = ?", (cnt, assign["community_job_id"]))
    _notify(db, assign["worker_id"], "Assigned to Community Project", "Your application for the community group project was accepted.", "Community", "/community")
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/community/jobs/<int:job_id>/progress", methods=["POST"])
@role_required("community", "admin")
def api_update_community_progress(job_id: int):
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        progress = max(0, min(100, int(data.get("progress_percent") or 0)))
    except ValueError:
        return jsonify({"error": "Invalid progress percentage"}), 400
    status = "Completed" if progress == 100 else "In Progress"
    db = get_db()
    db.execute("UPDATE community_jobs SET progress_percent = ?, status = ? WHERE id = ?", (progress, status, job_id))
    db.commit()
    return jsonify({"ok": True, "progress_percent": progress, "status": status})


@api_bp.route("/businesses/inquire", methods=["POST"])
def api_business_inquiry():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    try:
        business_id = int(data.get("business_id") or 0)
    except ValueError:
        return jsonify({"error": "Invalid business"}), 400
    sender_name = (data.get("sender_name") or (g.current_user["full_name"] if g.current_user else "")).strip()
    sender_contact = (data.get("sender_contact") or (g.current_user["phone"] if g.current_user else "")).strip()
    message = (data.get("message") or "").strip()

    if not business_id or not sender_name or not sender_contact or not message:
        return jsonify({"error": "Complete all inquiry fields."}), 400

    db = get_db()
    biz = db.execute("SELECT * FROM business_profiles WHERE id = ?", (business_id,)).fetchone()
    if not biz:
        return jsonify({"error": "Business not found"}), 404
    db.execute(
        "INSERT INTO business_inquiries (business_id, sender_id, sender_name, sender_contact, message) VALUES (?, ?, ?, ?, ?)",
        (business_id, g.current_user["id"] if g.current_user else None, sender_name, sender_contact, message),
    )
    _notify(db, biz["user_id"], f"New Shop Inquiry from {sender_name}", message[:80], "Business", "/businesses")
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/businesses/profile", methods=["POST"])
@role_required("business")
def api_update_business_profile():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    products = (data.get("products_services") or "").strip()
    opening_hours = (data.get("opening_hours") or "9:00 AM - 8:30 PM").strip()
    phone = (data.get("phone") or "").strip()
    db = get_db()
    db.execute(
        "UPDATE business_profiles SET products_services = ?, opening_hours = ?, phone = ? WHERE user_id = ?",
        (products, opening_hours, phone, g.current_user["id"]),
    )
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/notifications/read-all", methods=["POST"])
@login_required
def api_read_all_notifications():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    db = get_db()
    db.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ?", (g.current_user["id"],))
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/complaints", methods=["POST"])
@login_required
def api_create_complaint():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    subject = (data.get("subject") or "").strip()
    category = (data.get("category") or "Other").strip()
    severity = (data.get("severity") or "Normal").strip()
    description = (data.get("description") or "").strip()
    booking_id = data.get("booking_id")

    if len(subject) < 4 or len(description) < 8:
        return jsonify({"error": "Provide a clear subject and description."}), 400
    if category not in ("Pricing Dispute", "Service Quality", "Safety SOS", "Account/Verification", "Other"):
        category = "Other"
    if severity not in ("Normal", "Urgent", "SOS"):
        severity = "Normal"

    code = f"{'SOS' if severity == 'SOS' else 'CMP'}-2026-{secrets.randbelow(900) + 100}"
    db = get_db()
    db.execute(
        """INSERT INTO complaints (ticket_code, reporter_id, booking_id, subject, category, description, severity)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (code, g.current_user["id"], int(booking_id) if booking_id else None, subject, category, description, severity),
    )
    db.commit()
    return jsonify({"ok": True, "ticket_code": code})


@api_bp.route("/admin/verify-worker", methods=["POST"])
@role_required("admin")
def api_admin_verify_worker():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    doc_id = int(data.get("doc_id") or 0)
    decision = data.get("decision")
    note = (data.get("note") or "").strip()
    if decision not in ("Verified", "Rejected"):
        return jsonify({"error": "Invalid decision"}), 400

    db = get_db()
    doc = db.execute("SELECT * FROM verification_documents WHERE id = ?", (doc_id,)).fetchone()
    if not doc:
        return jsonify({"error": "Document not found"}), 404
    db.execute("UPDATE verification_documents SET status = ?, reviewer_note = ? WHERE id = ?", (decision, note, doc_id))
    db.execute("UPDATE worker_profiles SET verification_status = ? WHERE user_id = ?", (decision, doc["worker_id"]))
    _notify(db, doc["worker_id"], f"Verification {decision}", note or f"Your ID document status is now {decision}.", "Verification", "/dashboard/worker")
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/admin/resolve-complaint", methods=["POST"])
@role_required("admin")
def api_admin_resolve_complaint():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or request.form
    complaint_id = int(data.get("complaint_id") or 0)
    status = data.get("status")
    note = (data.get("resolution_note") or "").strip()
    if status not in ("Under Review", "Resolved", "Closed"):
        return jsonify({"error": "Invalid status"}), 400
    db = get_db()
    comp = db.execute("SELECT * FROM complaints WHERE id = ?", (complaint_id,)).fetchone()
    if not comp:
        return jsonify({"error": "Complaint not found"}), 404
    db.execute("UPDATE complaints SET status = ?, resolution_note = ? WHERE id = ?", (status, note, complaint_id))
    _notify(db, comp["reporter_id"], f"Ticket {comp['ticket_code']} Updated", f"Status: {status}. {note}", "Safety", "/safety")
    db.commit()
    return jsonify({"ok": True})


@api_bp.route("/ai-assistant", methods=["POST"])
def api_ai_assistant():
    if not verify_csrf_token():
        return jsonify({"error": "Invalid CSRF token"}), 403
    data = request.get_json(silent=True) or {}
    raw_message = (data.get("message") or "").strip()
    if not raw_message:
        return jsonify({"error": "Please enter a question or message for the assistant."}), 400
    if len(raw_message) > 1200:
        return jsonify({"error": "Message is too long (maximum 1,200 characters)."}), 400

    api_key = os.environ.get("GEMINI_API_KEY", "")
    if not api_key or api_key == "MY_GEMINI_API_KEY":
        return jsonify({"error": "AI Assistant is not configured yet. Please set GEMINI_API_KEY."}), 503
    if genai is None:
        return jsonify({"error": "google-genai package is not installed."}), 500

    db = get_db()
    workers = db.execute(
        """SELECT u.id, u.full_name, u.area, u.city, wp.primary_category, wp.hourly_rate, wp.avg_rating, wp.availability_status, wp.verification_status
           FROM users u JOIN worker_profiles wp ON wp.user_id = u.id
           WHERE u.role = 'worker' AND u.is_active = 1
           ORDER BY wp.verification_status = 'Verified' DESC, wp.avg_rating DESC LIMIT 12"""
    ).fetchall()
    services = db.execute(
        """SELECT s.title, s.category, s.base_price, s.price_unit, s.estimated_duration, u.full_name AS worker_name, u.area
           FROM services s JOIN users u ON u.id = s.worker_id
           WHERE s.is_active = 1 ORDER BY s.id ASC LIMIT 16"""
    ).fetchall()

    worker_lines = "\n".join(
        f"- {w['full_name']} (/worker/{w['id']}): {w['primary_category']} in {w['area']}, {w['city']} | ₹{int(w['hourly_rate'])}/hr | {w['avg_rating']}★ | {w['verification_status']}"
        for w in workers
    )
    service_lines = "\n".join(
        f"- {s['title']} ({s['category']}): ₹{int(s['base_price'])} {s['price_unit']} ({s['estimated_duration']}) by {s['worker_name']} in {s['area']}"
        for s in services
    )

    system_instruction = (
        "You are SEWAMITRA Sahayak, the helpful AI assistant for SEWAMITRA — a cooperative gig services platform in India.\n"
        f"Workers:\n{worker_lines}\nServices:\n{service_lines}\n"
        "Keep answers concise (under 140 words), practical, and grounded strictly in the catalog above."
    )

    try:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model="gemini-4-hydrogen",
            contents=raw_message,
            config=genai_types.GenerateContentConfig(system_instruction=system_instruction),
        )
        reply = (response.text or "").strip()
        return jsonify({"ok": True, "reply": reply})
    except Exception:
        return jsonify({"error": "AI assistant request failed. Please try again."}), 500
