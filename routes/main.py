from flask import Blueprint, render_template, request, redirect, url_for, g, current_app
from auth import login_required, role_required
from database import get_db

main_bp = Blueprint("main", __name__)

SERVICE_CATEGORIES = [
    {"name": "Electrician", "slug": "Electrician", "tagline": "MCB, wiring, fans & inverter repairs", "avg_rate": "₹300–₹850"},
    {"name": "Plumber", "slug": "Plumber", "tagline": "Leaks, CPVC piping, tanks & taps", "avg_rate": "₹280–₹750"},
    {"name": "Carpenter", "slug": "Carpenter", "tagline": "Wardrobes, door locks & kitchen fittings", "avg_rate": "₹350–₹900"},
    {"name": "Painter", "slug": "Painter", "tagline": "Interior emulsion, putty & waterproofing", "avg_rate": "₹400–₹2,800"},
    {"name": "House Cleaning", "slug": "House Cleaning", "tagline": "Deep kitchen, bathroom & sofa care", "avg_rate": "₹280–₹1,800"},
    {"name": "Appliance Repair", "slug": "Appliance Repair", "tagline": "AC, washing machine & fridge repair", "avg_rate": "₹350–₹1,200"},
    {"name": "Gardening", "slug": "Gardening", "tagline": "Terrace gardens, drip & pruning", "avg_rate": "₹300–₹950"},
    {"name": "Home Maintenance", "slug": "Home Maintenance", "tagline": "Monsoon sealing, drilling & upkeep", "avg_rate": "₹300–₹800"},
    {"name": "Driver", "slug": "Driver", "tagline": "Verified city & outstation chauffeurs", "avg_rate": "₹250–₹1,200"},
    {"name": "Other Household Services", "slug": "Other Household Services", "tagline": "Shifting help, pest care & custom errands", "avg_rate": "₹250–₹1,000"},
]


@main_bp.route("/")
def home():
    db = get_db()
    featured_workers = db.execute(
        """SELECT u.id, u.full_name, u.city, u.area, u.avatar_url,
                  wp.primary_category, wp.skills, wp.experience_years, wp.hourly_rate,
                  wp.availability_status, wp.verification_status, wp.avg_rating, wp.total_reviews, wp.completed_jobs
           FROM users u
           JOIN worker_profiles wp ON wp.user_id = u.id
           WHERE u.role = 'worker' AND u.is_active = 1
           ORDER BY (u.avatar_url != '') DESC, wp.verification_status = 'Verified' DESC, wp.avg_rating DESC
           LIMIT 4"""
    ).fetchall()

    nearby_services = db.execute(
        """SELECT s.*, u.full_name AS worker_name, u.area, u.city, wp.verification_status, wp.avg_rating
           FROM services s
           JOIN users u ON u.id = s.worker_id
           JOIN worker_profiles wp ON wp.user_id = u.id
           WHERE s.is_active = 1
             AND s.id IN (SELECT MIN(id) FROM services WHERE is_active = 1 GROUP BY category)
           ORDER BY s.id ASC
           LIMIT 6"""
    ).fetchall()

    community_projects = db.execute(
        """SELECT cj.*, cp.organization_name, cp.organization_type
           FROM community_jobs cj
           JOIN community_profiles cp ON cp.user_id = cj.community_id
           ORDER BY cj.id DESC
           LIMIT 2"""
    ).fetchall()

    businesses = db.execute(
        "SELECT * FROM business_profiles WHERE verified = 1 ORDER BY id ASC LIMIT 4"
    ).fetchall()

    testimonials = db.execute(
        """SELECT r.*, u1.full_name AS reviewer_name, u1.area AS reviewer_area,
                  u2.full_name AS reviewee_name, b.category
           FROM reviews r
           JOIN users u1 ON u1.id = r.reviewer_id
           JOIN users u2 ON u2.id = r.reviewee_id
           JOIN bookings b ON b.id = r.booking_id
           WHERE r.reviewer_role = 'customer'
           ORDER BY r.id DESC
           LIMIT 3"""
    ).fetchall()

    return render_template(
        "home.html",
        categories=SERVICE_CATEGORIES,
        featured_workers=featured_workers,
        nearby_services=nearby_services,
        community_projects=community_projects,
        businesses=businesses,
        testimonials=testimonials,
    )


@main_bp.route("/about")
def about_page():
    db = get_db()
    stats = {
        "workers": db.execute("SELECT COUNT(*) FROM users WHERE role = 'worker'").fetchone()[0],
        "verified_workers": db.execute("SELECT COUNT(*) FROM worker_profiles WHERE verification_status = 'Verified'").fetchone()[0],
        "communities": db.execute("SELECT COUNT(*) FROM community_profiles").fetchone()[0],
        "businesses": db.execute("SELECT COUNT(*) FROM business_profiles").fetchone()[0],
    }
    return render_template("about.html", stats=stats)


@main_bp.route("/dashboard")
@login_required
def dashboard_redirect():
    role = g.current_user["role"]
    if role == "worker":
        return redirect(url_for("main.worker_dashboard"))
    if role == "community":
        return redirect(url_for("main.community_page"))
    if role == "business":
        return redirect(url_for("main.businesses_page"))
    if role == "admin":
        return redirect(url_for("main.admin_dashboard"))
    return redirect(url_for("main.customer_dashboard"))


@main_bp.route("/dashboard/customer")
@role_required("customer", "admin")
def customer_dashboard():
    db = get_db()
    uid = g.current_user["id"]
    profile = db.execute("SELECT * FROM customer_profiles WHERE user_id = ?", (uid,)).fetchone()
    wallet = db.execute("SELECT * FROM wallet WHERE user_id = ?", (uid,)).fetchone()
    bookings = db.execute(
        """SELECT b.*, u.full_name AS worker_name, u.phone AS worker_phone, wp.primary_category
           FROM bookings b
           JOIN users u ON u.id = b.worker_id
           LEFT JOIN worker_profiles wp ON wp.user_id = u.id
           WHERE b.customer_id = ?
           ORDER BY b.id DESC""",
        (uid,),
    ).fetchall()
    unread_messages = db.execute(
        "SELECT COUNT(*) FROM messages WHERE receiver_id = ? AND is_read = 0", (uid,)
    ).fetchone()[0]
    return render_template(
        "dashboard_customer.html",
        profile=profile,
        wallet=wallet,
        bookings=bookings,
        unread_messages=unread_messages,
        categories=SERVICE_CATEGORIES,
    )


@main_bp.route("/dashboard/worker")
@role_required("worker", "admin")
def worker_dashboard():
    db = get_db()
    uid = g.current_user["id"]
    wp = db.execute("SELECT * FROM worker_profiles WHERE user_id = ?", (uid,)).fetchone()
    wallet = db.execute("SELECT * FROM wallet WHERE user_id = ?", (uid,)).fetchone()
    services = db.execute("SELECT * FROM services WHERE worker_id = ? ORDER BY id DESC", (uid,)).fetchall()
    bookings = db.execute(
        """SELECT b.*, u.full_name AS customer_name, u.phone AS customer_phone, u.area AS customer_area
           FROM bookings b
           JOIN users u ON u.id = b.customer_id
           WHERE b.worker_id = ?
           ORDER BY b.id DESC""",
        (uid,),
    ).fetchall()
    docs = db.execute("SELECT * FROM verification_documents WHERE worker_id = ? ORDER BY id DESC", (uid,)).fetchall()
    transactions = db.execute(
        "SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 6", (uid,)
    ).fetchall()
    return render_template(
        "dashboard_worker.html",
        worker_profile=wp,
        wallet=wallet,
        services=services,
        bookings=bookings,
        docs=docs,
        transactions=transactions,
        categories=SERVICE_CATEGORIES,
    )


@main_bp.route("/services")
def services_page():
    db = get_db()
    counts = {
        row["category"]: row["cnt"]
        for row in db.execute("SELECT category, COUNT(*) AS cnt FROM services WHERE is_active = 1 GROUP BY category").fetchall()
    }
    all_services = db.execute(
        """SELECT s.*, u.full_name AS worker_name, u.city, u.area, wp.avg_rating, wp.verification_status
           FROM services s
           JOIN users u ON u.id = s.worker_id
           JOIN worker_profiles wp ON wp.user_id = u.id
           WHERE s.is_active = 1
           ORDER BY wp.avg_rating DESC, s.base_price ASC"""
    ).fetchall()
    return render_template("services.html", categories=SERVICE_CATEGORIES, counts=counts, services=all_services)


@main_bp.route("/workers")
def workers_page():
    db = get_db()
    q = (request.args.get("q") or "").strip()
    category = (request.args.get("category") or "").strip()
    location = (request.args.get("location") or "").strip()
    availability = (request.args.get("availability") or "").strip()
    max_rate = request.args.get("max_rate") or ""

    sql = """
        SELECT u.id, u.full_name, u.city, u.area, u.avatar_url,
               wp.primary_category, wp.skills, wp.experience_years, wp.bio, wp.hourly_rate,
               wp.service_radius_km, wp.availability_status, wp.verification_status,
               wp.avg_rating, wp.total_reviews, wp.completed_jobs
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
        params.extend([f"%{location.lower()}%", f"%{location.lower()}%"])
    if availability:
        sql += " AND wp.availability_status = ?"
        params.append(availability)
    if max_rate and max_rate.isdigit():
        sql += " AND wp.hourly_rate <= ?"
        params.append(float(max_rate))
    if q:
        sql += " AND (LOWER(u.full_name) LIKE ? OR LOWER(wp.skills) LIKE ? OR LOWER(wp.primary_category) LIKE ? OR LOWER(wp.bio) LIKE ?)"
        like_q = f"%{q.lower()}%"
        params.extend([like_q, like_q, like_q, like_q])

    sql += " ORDER BY wp.verification_status = 'Verified' DESC, wp.avg_rating DESC"
    workers = db.execute(sql, params).fetchall()

    return render_template(
        "workers.html",
        workers=workers,
        categories=SERVICE_CATEGORIES,
        filters={"q": q, "category": category, "location": location, "availability": availability, "max_rate": max_rate},
    )


@main_bp.route("/worker/<int:worker_id>")
def worker_profile_page(worker_id: int):
    db = get_db()
    worker = db.execute(
        """SELECT u.id, u.full_name, u.phone, u.city, u.area, u.avatar_url, u.created_at,
                  wp.*
           FROM users u
           JOIN worker_profiles wp ON wp.user_id = u.id
           WHERE u.id = ? AND u.role = 'worker'""",
        (worker_id,),
    ).fetchone()
    if not worker:
        return render_template("workers.html", workers=[], categories=SERVICE_CATEGORIES, filters={}), 404

    services = db.execute("SELECT * FROM services WHERE worker_id = ? AND is_active = 1", (worker_id,)).fetchall()
    reviews = db.execute(
        """SELECT r.*, u.full_name AS reviewer_name, u.area AS reviewer_area, b.service_title
           FROM reviews r
           JOIN users u ON u.id = r.reviewer_id
           JOIN bookings b ON b.id = r.booking_id
           WHERE r.reviewee_id = ?
           ORDER BY r.id DESC""",
        (worker_id,),
    ).fetchall()

    return render_template("worker_profile.html", worker=worker, services=services, reviews=reviews)


@main_bp.route("/bookings")
@login_required
def bookings_page():
    db = get_db()
    uid = g.current_user["id"]
    role = g.current_user["role"]

    if role == "worker":
        bookings = db.execute(
            """SELECT b.*, u.full_name AS counterparty_name, u.phone AS counterparty_phone, u.area AS counterparty_area
               FROM bookings b
               JOIN users u ON u.id = b.customer_id
               WHERE b.worker_id = ?
               ORDER BY b.id DESC""",
            (uid,),
        ).fetchall()
    elif role == "admin":
        bookings = db.execute(
            """SELECT b.*, uc.full_name AS counterparty_name, uw.full_name AS worker_name
               FROM bookings b
               JOIN users uc ON uc.id = b.customer_id
               JOIN users uw ON uw.id = b.worker_id
               ORDER BY b.id DESC"""
        ).fetchall()
    else:
        bookings = db.execute(
            """SELECT b.*, u.full_name AS counterparty_name, u.phone AS counterparty_phone, u.area AS counterparty_area
               FROM bookings b
               JOIN users u ON u.id = b.worker_id
               WHERE b.customer_id = ?
               ORDER BY b.id DESC""",
            (uid,),
        ).fetchall()

    selected_id = request.args.get("id", type=int)
    selected_booking = None
    quotations = []
    if bookings:
        if selected_id:
            selected_booking = next((b for b in bookings if b["id"] == selected_id), bookings[0])
        else:
            selected_booking = bookings[0]
        quotations = db.execute(
            """SELECT q.*, u.full_name AS sender_name
               FROM quotations q
               JOIN users u ON u.id = q.sender_id
               WHERE q.booking_id = ?
               ORDER BY q.id ASC""",
            (selected_booking["id"],),
        ).fetchall()

    wallet = db.execute("SELECT * FROM wallet WHERE user_id = ?", (uid,)).fetchone()
    return render_template(
        "bookings.html",
        bookings=bookings,
        selected_booking=selected_booking,
        quotations=quotations,
        wallet=wallet,
        razorpay_key_id=current_app.config.get("RAZORPAY_TEST_KEY_ID", "rzp_test_sewamitra_demo"),
    )


@main_bp.route("/wallet")
@login_required
def wallet_page():
    db = get_db()
    uid = g.current_user["id"]
    wallet = db.execute("SELECT * FROM wallet WHERE user_id = ?", (uid,)).fetchone()
    transactions = db.execute("SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC", (uid,)).fetchall()
    return render_template(
        "wallet.html",
        wallet=wallet,
        transactions=transactions,
        razorpay_key_id=current_app.config.get("RAZORPAY_TEST_KEY_ID", "rzp_test_sewamitra_demo"),
    )


@main_bp.route("/community")
def community_page():
    db = get_db()
    jobs = db.execute(
        """SELECT cj.*, cp.organization_name, cp.organization_type, cp.member_count
           FROM community_jobs cj
           JOIN community_profiles cp ON cp.user_id = cj.community_id
           ORDER BY cj.id DESC"""
    ).fetchall()
    assignments_by_job = {}
    for row in db.execute(
        """SELECT cja.*, u.full_name AS worker_name, wp.primary_category, wp.verification_status
           FROM community_job_assignments cja
           JOIN users u ON u.id = cja.worker_id
           LEFT JOIN worker_profiles wp ON wp.user_id = u.id
           ORDER BY cja.id DESC"""
    ).fetchall():
        assignments_by_job.setdefault(row["community_job_id"], []).append(row)

    my_community_profile = None
    if g.current_user and g.current_user["role"] == "community":
        my_community_profile = db.execute(
            "SELECT * FROM community_profiles WHERE user_id = ?", (g.current_user["id"],)
        ).fetchone()

    return render_template(
        "community.html",
        jobs=jobs,
        assignments_by_job=assignments_by_job,
        categories=SERVICE_CATEGORIES,
        my_community_profile=my_community_profile,
    )


@main_bp.route("/businesses")
def businesses_page():
    db = get_db()
    q = (request.args.get("q") or "").strip()
    cat = (request.args.get("category") or "").strip()

    sql = "SELECT * FROM business_profiles WHERE 1=1"
    params = []
    if cat:
        sql += " AND category = ?"
        params.append(cat)
    if q:
        sql += " AND (LOWER(business_name) LIKE ? OR LOWER(products_services) LIKE ? OR LOWER(address) LIKE ?)"
        lk = f"%{q.lower()}%"
        params.extend([lk, lk, lk])
    sql += " ORDER BY id ASC"
    businesses = db.execute(sql, params).fetchall()

    my_business = None
    inquiries = []
    if g.current_user and g.current_user["role"] == "business":
        my_business = db.execute("SELECT * FROM business_profiles WHERE user_id = ?", (g.current_user["id"],)).fetchone()
        if my_business:
            inquiries = db.execute(
                "SELECT * FROM business_inquiries WHERE business_id = ? ORDER BY id DESC", (my_business["id"],)
            ).fetchall()

    return render_template(
        "businesses.html",
        businesses=businesses,
        my_business=my_business,
        inquiries=inquiries,
        filters={"q": q, "category": cat},
    )


@main_bp.route("/notifications")
@login_required
def notifications_page():
    db = get_db()
    notifs = db.execute(
        "SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC", (g.current_user["id"],)
    ).fetchall()
    return render_template("notifications.html", notifications=notifs)


@main_bp.route("/messages")
@login_required
def messages_page():
    db = get_db()
    uid = g.current_user["id"]
    partner_id = request.args.get("with", type=int)

    partners = db.execute(
        """SELECT DISTINCT u.id, u.full_name, u.role, u.area, u.avatar_url
           FROM users u
           WHERE u.id != ? AND u.id IN (
               SELECT receiver_id FROM messages WHERE sender_id = ?
               UNION
               SELECT sender_id FROM messages WHERE receiver_id = ?
               UNION
               SELECT worker_id FROM bookings WHERE customer_id = ?
               UNION
               SELECT customer_id FROM bookings WHERE worker_id = ?
           )
           ORDER BY u.full_name ASC""",
        (uid, uid, uid, uid, uid),
    ).fetchall()

    if not partners:
        partners = db.execute(
            "SELECT id, full_name, role, area, avatar_url FROM users WHERE id != ? AND role IN ('worker', 'customer') LIMIT 5",
            (uid,),
        ).fetchall()

    selected_partner = None
    thread = []
    if partners:
        if partner_id:
            selected_partner = next((p for p in partners if p["id"] == partner_id), None)
            if not selected_partner:
                selected_partner = db.execute(
                    "SELECT id, full_name, role, area, avatar_url FROM users WHERE id = ?", (partner_id,)
                ).fetchone()
        if not selected_partner:
            selected_partner = partners[0]

        if selected_partner:
            thread = db.execute(
                """SELECT m.*, u.full_name AS sender_name
                   FROM messages m
                   JOIN users u ON u.id = m.sender_id
                   WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
                   ORDER BY m.id ASC""",
                (uid, selected_partner["id"], selected_partner["id"], uid),
            ).fetchall()
            db.execute(
                "UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ?",
                (selected_partner["id"], uid),
            )
            db.commit()

    return render_template("messages.html", partners=partners, selected_partner=selected_partner, thread=thread)


@main_bp.route("/reviews")
def reviews_page():
    db = get_db()
    reviews = db.execute(
        """SELECT r.*, u1.full_name AS reviewer_name, u2.full_name AS reviewee_name,
                  b.booking_code, b.service_title, b.category
           FROM reviews r
           JOIN users u1 ON u1.id = r.reviewer_id
           JOIN users u2 ON u2.id = r.reviewee_id
           JOIN bookings b ON b.id = r.booking_id
           ORDER BY r.id DESC"""
    ).fetchall()

    eligible_bookings = []
    if g.current_user:
        uid = g.current_user["id"]
        eligible_bookings = db.execute(
            """SELECT b.*, uc.full_name AS customer_name, uw.full_name AS worker_name
               FROM bookings b
               JOIN users uc ON uc.id = b.customer_id
               JOIN users uw ON uw.id = b.worker_id
               WHERE b.status IN ('Completed', 'Paid')
                 AND (b.customer_id = ? OR b.worker_id = ?)
                 AND b.id NOT IN (SELECT booking_id FROM reviews WHERE reviewer_id = ?)""",
            (uid, uid, uid),
        ).fetchall()

    return render_template("reviews.html", reviews=reviews, eligible_bookings=eligible_bookings)


@main_bp.route("/safety")
def safety_page():
    db = get_db()
    complaints = []
    bookings = []
    if g.current_user:
        uid = g.current_user["id"]
        complaints = db.execute(
            "SELECT * FROM complaints WHERE reporter_id = ? ORDER BY id DESC", (uid,)
        ).fetchall()
        bookings = db.execute(
            "SELECT id, booking_code, service_title FROM bookings WHERE customer_id = ? OR worker_id = ? ORDER BY id DESC",
            (uid, uid),
        ).fetchall()
    return render_template("safety.html", complaints=complaints, bookings=bookings)


@main_bp.route("/admin")
@role_required("admin")
def admin_dashboard():
    db = get_db()
    stats = {
        "users": db.execute("SELECT COUNT(*) FROM users").fetchone()[0],
        "workers": db.execute("SELECT COUNT(*) FROM users WHERE role = 'worker'").fetchone()[0],
        "bookings": db.execute("SELECT COUNT(*) FROM bookings").fetchone()[0],
        "open_complaints": db.execute("SELECT COUNT(*) FROM complaints WHERE status IN ('Open', 'Under Review')").fetchone()[0],
        "pending_docs": db.execute("SELECT COUNT(*) FROM verification_documents WHERE status = 'Pending'").fetchone()[0],
        "community_jobs": db.execute("SELECT COUNT(*) FROM community_jobs").fetchone()[0],
    }
    verification_queue = db.execute(
        """SELECT vd.*, u.full_name, u.email, u.city, u.area, wp.primary_category, wp.verification_status
           FROM verification_documents vd
           JOIN users u ON u.id = vd.worker_id
           LEFT JOIN worker_profiles wp ON wp.user_id = u.id
           ORDER BY vd.status = 'Pending' DESC, vd.id DESC"""
    ).fetchall()
    complaints = db.execute(
        """SELECT c.*, u.full_name AS reporter_name, u.role AS reporter_role
           FROM complaints c
           JOIN users u ON u.id = c.reporter_id
           ORDER BY c.severity = 'SOS' DESC, c.status = 'Open' DESC, c.id DESC"""
    ).fetchall()
    users_list = db.execute(
        "SELECT id, full_name, email, role, city, area, is_active, created_at FROM users ORDER BY id DESC LIMIT 25"
    ).fetchall()
    return render_template(
        "admin.html",
        stats=stats,
        verification_queue=verification_queue,
        complaints=complaints,
        users_list=users_list,
    )
