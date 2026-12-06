import sqlite3
from pathlib import Path
from flask import g, current_app
from auth import hash_password

BASE_DIR = Path(__file__).resolve().parent


def get_db() -> sqlite3.Connection:
    if "db" not in g:
        db_path = current_app.config["DATABASE_PATH"]
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        g.db = conn
    return g.db


def close_db(e=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db(db_path: str):
    schema_path = BASE_DIR / "schema.sql"
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    with open(schema_path, "r", encoding="utf-8") as f:
        conn.executescript(f.read())
    conn.commit()
    seed_demo_data(conn)
    conn.close()


def seed_demo_data(conn: sqlite3.Connection):
    cur = conn.cursor()
    existing = cur.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if existing > 0:
        return

    demo_pw = hash_password("Demo@1234")

    # 1. Seed Users (Customer, 8 Workers, 2 Communities, 4 Local Businesses)
    users_seed = [
        ("Aarav Deshmukh", "customer@sewamitra.in", "+91 98230 11223", demo_pw, "customer", "Pune", "Kothrud", ""),
        ("Priya Kulkarni", "priya.customer@sewamitra.in", "+91 98230 44556", demo_pw, "customer", "Pune", "Baner", ""),
        ("Rajesh Kamble", "rajesh.worker@sewamitra.in", "+91 97650 10001", demo_pw, "worker", "Pune", "Kothrud", "/src/assets/images/worker_electrician_1796478970423.jpg"),
        ("Suresh Patil", "suresh.worker@sewamitra.in", "+91 97650 10002", demo_pw, "worker", "Pune", "Shivajinagar", "/src/assets/images/worker_plumber_1796478971089.jpg"),
        ("Ramesh Vishwakarma", "ramesh.worker@sewamitra.in", "+91 97650 10003", demo_pw, "worker", "Pune", "Karve Nagar", "/src/assets/images/worker_carpenter_1796478971152.jpg"),
        ("Sunita Pawar", "sunita.worker@sewamitra.in", "+91 97650 10004", demo_pw, "worker", "Pune", "Baner", "/src/assets/images/worker_cleaning_specialist_1796480317255.jpg"),
        ("Vikram Shinde", "vikram.worker@sewamitra.in", "+91 97650 10005", demo_pw, "worker", "Pune", "Hadapsar", ""),
        ("Mahesh Jadhav", "mahesh.worker@sewamitra.in", "+91 97650 10006", demo_pw, "worker", "Pune", "Wakad", ""),
        ("Kavita Nair", "kavita.worker@sewamitra.in", "+91 97650 10007", demo_pw, "worker", "Pune", "Aundh", ""),
        ("Deepak More", "deepak.worker@sewamitra.in", "+91 97650 10008", demo_pw, "worker", "Pune", "Viman Nagar", ""),
        ("Greenfield Heights RWA", "community@sewamitra.in", "+91 98811 22334", demo_pw, "community", "Pune", "Baner", ""),
        ("Sahyadri Vidyalaya Trust", "school.community@sewamitra.in", "+91 98811 55667", demo_pw, "community", "Pune", "Kothrud", ""),
        ("Mahalaxmi Electrical & Hardware", "business@sewamitra.in", "+91 99220 77881", demo_pw, "business", "Pune", "Kothrud", ""),
        ("Narmada Sanitary & Pipe Mart", "pipes.business@sewamitra.in", "+91 99220 77882", demo_pw, "business", "Pune", "Shivajinagar", ""),
        ("Deccan Paints & Timber Co.", "paints.business@sewamitra.in", "+91 99220 77883", demo_pw, "business", "Pune", "Karve Nagar", ""),
        ("Kothrud Tool Rental Hub", "tools.business@sewamitra.in", "+91 99220 77884", demo_pw, "business", "Pune", "Kothrud", ""),
    ]

    cur.executemany(
        """INSERT INTO users (full_name, email, phone, password_hash, role, city, area, avatar_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        users_seed,
    )

    # Fetch IDs by email
    id_by_email = {
        row["email"]: row["id"]
        for row in cur.execute("SELECT id, email FROM users").fetchall()
    }

    # Customer profiles
    cur.execute(
        "INSERT INTO customer_profiles (user_id, address, landmark, preferred_language, emergency_contact) VALUES (?, ?, ?, ?, ?)",
        (id_by_email["customer@sewamitra.in"], "Flat 302, Gulmohar Residency, Paud Road, Kothrud, Pune", "Near MIT College Gate", "English / Marathi", "+91 98230 99001"),
    )
    cur.execute(
        "INSERT INTO customer_profiles (user_id, address, landmark, preferred_language, emergency_contact) VALUES (?, ?, ?, ?, ?)",
        (id_by_email["priya.customer@sewamitra.in"], "B-14, Emerald Park, Baner Road, Pune", "Opposite Balewadi High Street", "English / Hindi", "+91 98230 99002"),
    )

    # Worker profiles
    workers_data = [
        ("rajesh.worker@sewamitra.in", "Electrician", "MCB Panel Repair, Inverter Wiring, Ceiling Fan, Home Earthing, Smart Switches", 9, "Licensed wireman specializing in residential fault diagnostics, distribution boards, and solar-ready inverter setups with transparent flat rates.", 350, 12, "Available", "Verified", 4.9, 42, 138, 18.5074, 73.8077),
        ("suresh.worker@sewamitra.in", "Plumber", "Leak Detection, CPVC Piping, Bathroom Fittings, Water Tank Valve, Drain Unclogging", 11, "Independent plumbing technician focused on zero-breakage leak repair, overhead tank maintenance, and bathroom fixture upgrades.", 320, 15, "Available", "Verified", 4.8, 37, 121, 18.5308, 73.8475),
        ("ramesh.worker@sewamitra.in", "Carpenter", "Custom Wardrobe Hinge Repair, Modular Kitchen Fitting, Door Alignment, Wooden Polish", 14, "Master carpenter offering durable residential woodwork, cabinet restoration, and custom shelving built to last.", 400, 10, "Available", "Verified", 4.9, 29, 94, 18.4910, 73.8165),
        ("sunita.worker@sewamitra.in", "House Cleaning", "Deep Kitchen Cleaning, Sofa Shampooing, Move-in Sanitization, Bathroom Descaling", 6, "Eco-friendly home deep cleaning specialist leading a cooperative two-person sanitation unit using non-toxic cleaners.", 280, 12, "Available", "Verified", 4.8, 31, 110, 18.5590, 73.7868),
        ("vikram.worker@sewamitra.in", "Appliance Repair", "Split AC Servicing, Washing Machine PCB, Refrigerator Gas Refill, Microwave Repair", 8, "Multi-brand appliance technician providing honest component-level repairs instead of unnecessary part replacements.", 380, 18, "Available", "Verified", 4.7, 24, 86, 18.5089, 73.9259),
        ("mahesh.worker@sewamitra.in", "Painter", "Interior Wall Emulsion, Waterproofing Coat, Texture Accent Wall, Wood Enamel", 10, "Precision interior & exterior painter delivering dust-free masking, damp-proof priming, and clean finishes.", 450, 15, "Busy", "Verified", 4.7, 19, 63, 18.5987, 73.7688),
        ("kavita.worker@sewamitra.in", "Gardening", "Balcony Terrace Garden, Drip Irrigation, Lawn Pruning, Organic Composting", 7, "Urban horticulturist helping homes and housing societies build thriving native gardens and automated drip systems.", 300, 14, "Available", "Verified", 4.9, 22, 74, 18.5580, 73.8075),
        ("deepak.worker@sewamitra.in", "Driver", "Outstation Trip Driver, Daily Office Commute, Airport Pickup, Senior Citizen Escort", 12, "Verified defensive driver fluent in automatic & manual SUVs/sedans with clean police-verified record.", 250, 25, "Available", "Pending", 4.6, 15, 58, 18.5679, 73.9143),
    ]
    for email, cat, skills, exp, bio, rate, rad, avail, verif, rating, revs, jobs, lat, lng in workers_data:
        cur.execute(
            """INSERT INTO worker_profiles (
                user_id, primary_category, skills, experience_years, bio, hourly_rate,
                service_radius_km, availability_status, verification_status,
                avg_rating, total_reviews, completed_jobs, latitude, longitude
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (id_by_email[email], cat, skills, exp, bio, rate, rad, avail, verif, rating, revs, jobs, lat, lng),
        )

    # Community profiles
    cur.execute(
        "INSERT INTO community_profiles (user_id, organization_name, organization_type, registration_no, member_count, address, coordinator_phone) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (id_by_email["community@sewamitra.in"], "Greenfield Heights Co-op Housing Society", "Housing Society", "MH/PUN/HSG/2018/4412", 180, "Plot 12, Baner-Pashan Link Road, Pune", "+91 98811 22334"),
    )
    cur.execute(
        "INSERT INTO community_profiles (user_id, organization_name, organization_type, registration_no, member_count, address, coordinator_phone) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (id_by_email["school.community@sewamitra.in"], "Sahyadri Vidyalaya Educational Trust", "School / Campus", "MH/EDU/TRUST/2011/098", 650, "Paud Road, Kothrud, Pune", "+91 98811 55667"),
    )

    # Business profiles
    businesses_seed = [
        ("business@sewamitra.in", "Mahalaxmi Electrical & Hardware", "Electrical & Hardware", "Authorised distributor for Polycab wires, Havells MCBs, LED fixtures, and copper earthing kits with contractor pickup.", "Shop 4, Vanaz Corner, Kothrud, Pune", "Pune", "+91 99220 77881", "27AABCM1234F1Z5", "MCB Distribution Boxes, Copper Wiring Coils, Inverter Batteries, Ceiling Fans, Multimeters", "8:30 AM - 9:00 PM"),
        ("pipes.business@sewamitra.in", "Narmada Sanitary & Pipe Mart", "Plumbing Supplies", "Wholesale & retail CPVC/UPVC pipes, Jaquar spare cartridges, brass ball valves, and rooftop tank floats.", "118 JM Road Extension, Shivajinagar, Pune", "Pune", "+91 99220 77882", "27AABCN5678G1Z2", "Astral CPVC Pipes, Brass Angle Valves, Concealed Cistern Kits, Submersible Pumps", "9:00 AM - 8:30 PM"),
        ("paints.business@sewamitra.in", "Deccan Paints & Timber Co.", "Paints & Woodwork", "Computerized tinting studio for exterior waterproofing emulsions, marine plywood, and stainless cabinet hinges.", "Plot 22, Karve Nagar Main Road, Pune", "Pune", "+91 99220 77883", "27AABCD9012H1Z8", "Weatherproof Exterior Paint, Waterproof Primer, BWP Plywood, Hettich Hinges", "9:00 AM - 8:00 PM"),
        ("tools.business@sewamitra.in", "Kothrud Tool Rental Hub", "Equipment & Tool Rental", "Daily cooperative tool rentals for independent gig workers—hammer drills, pressure washers, scaffolding ladders.", "Lane 3, Rambaug Colony, Kothrud, Pune", "Pune", "+91 99220 77884", "27AABCK3456J1Z1", "Bosch Rotary Hammer Rental, High-Pressure Jet Washer, Aluminium Extension Ladders, Tile Cutter", "7:30 AM - 8:30 PM"),
    ]
    for email, bname, cat, desc, addr, city, phone, gst, prods, hours in businesses_seed:
        cur.execute(
            """INSERT INTO business_profiles (user_id, business_name, category, description, address, city, phone, gst_or_license, products_services, opening_hours, verified)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
            (id_by_email[email], bname, cat, desc, addr, city, phone, gst, prods, hours),
        )

    # Services catalog
    services_seed = [
        ("rajesh.worker@sewamitra.in", "Electrician", "MCB Trip & Distribution Board Diagnostics", "Complete load check, burnt terminal replacement, and ELCB safety testing.", 450, "per visit", "1-2 hrs"),
        ("rajesh.worker@sewamitra.in", "Electrician", "Inverter & Battery Home Backup Installation", "Clean single-phase inverter wiring with dedicated backup line isolation.", 850, "per installation", "2-3 hrs"),
        ("suresh.worker@sewamitra.in", "Plumber", "Concealed Tap & Flush Valve Repair", "Cartridge replacement and pressure balancing without breaking bathroom tiles.", 400, "per visit", "1 hr"),
        ("suresh.worker@sewamitra.in", "Plumber", "Overhead Water Tank Cleaning & Float Valve", "Mechanical scrubbing, anti-bacterial rinse, and auto-cutoff float setup.", 750, "per tank", "2 hrs"),
        ("ramesh.worker@sewamitra.in", "Carpenter", "Modular Wardrobe Hinge & Channel Alignment", "Soft-close hydraulic hinge replacement and sliding channel leveling.", 500, "per visit", "1-2 hrs"),
        ("ramesh.worker@sewamitra.in", "Carpenter", "Main Door Lock & Safety Latch Fitting", "Precision mortise lock installation and wooden frame planing.", 600, "per door", "1.5 hrs"),
        ("sunita.worker@sewamitra.in", "House Cleaning", "2BHK Deep Kitchen & Bathroom Sanitization", "Degreasing chimney hood, tile grout descaling, and cabinet interior wipe.", 1650, "per package", "4 hrs"),
        ("vikram.worker@sewamitra.in", "Appliance Repair", "Split AC Foam-Jet Servicing & Drain Flush", "Indoor/outdoor coil pressure wash, filter sanitize, and cooling temp check.", 599, "per unit", "1 hr"),
        ("mahesh.worker@sewamitra.in", "Painter", "Damp Wall Waterproofing & Repainting (1 Room)", "Crack putty fill, damp-block primer coat, and 2 coats low-VOC emulsion.", 2800, "per room", "1 day"),
        ("kavita.worker@sewamitra.in", "Gardening", "Balcony Drip Irrigation & Seasonal Pruning", "16-pot micro-drip tubing setup with timer valve and organic soil feeding.", 950, "per setup", "2-3 hrs"),
        ("deepak.worker@sewamitra.in", "Driver", "Full-Day City / Outstation Chauffeur (8 hrs)", "Verified local driver for family errands, hospital visits, or Pune-Mumbai trips.", 1100, "per 8 hrs", "8 hrs"),
        ("suresh.worker@sewamitra.in", "Home Maintenance", "Monsoon Roof Drain & Sealant Checkup", "Terrace outlet clearing, silicon joint sealing, and rainwater pipe check.", 650, "per visit", "2 hrs"),
    ]
    for email, cat, title, desc, price, unit, dur in services_seed:
        cur.execute(
            "INSERT INTO services (worker_id, category, title, description, base_price, price_unit, estimated_duration) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (id_by_email[email], cat, title, desc, price, unit, dur),
        )

    # Wallets for every user
    for email, uid in id_by_email.items():
        initial_bal = 3500.0 if email == "customer@sewamitra.in" else (4850.0 if "worker" in email else 15000.0 if "community" in email else 1200.0)
        cur.execute("INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, ?, ?)", (uid, initial_bal, 0.0))

    wallet_by_uid = {
        row["user_id"]: row["id"]
        for row in cur.execute("SELECT id, user_id FROM wallet").fetchall()
    }

    # Bookings & Negotiations
    cust1 = id_by_email["customer@sewamitra.in"]
    cust2 = id_by_email["priya.customer@sewamitra.in"]
    w_elec = id_by_email["rajesh.worker@sewamitra.in"]
    w_plum = id_by_email["suresh.worker@sewamitra.in"]
    w_carp = id_by_email["ramesh.worker@sewamitra.in"]

    srv_elec = cur.execute("SELECT id FROM services WHERE worker_id = ? LIMIT 1", (w_elec,)).fetchone()["id"]
    srv_plum = cur.execute("SELECT id FROM services WHERE worker_id = ? LIMIT 1", (w_plum,)).fetchone()["id"]
    srv_carp = cur.execute("SELECT id FROM services WHERE worker_id = ? LIMIT 1", (w_carp,)).fetchone()["id"]

    cur.execute(
        """INSERT INTO bookings (
            booking_code, customer_id, worker_id, service_id, category, service_title,
            description, scheduled_date, scheduled_time, address, proposed_budget, agreed_price,
            status, payment_status, payment_method
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        ("SM-2026-101", cust1, w_elec, srv_elec, "Electrician", "MCB Trip & Distribution Board Diagnostics",
         "Main RCCB trips whenever geyser and microwave run simultaneously. Need load balancing check.",
         "2026-12-07", "10:30 AM", "Flat 302, Gulmohar Residency, Kothrud, Pune", 500, 480, "Negotiating", "Unpaid", ""),
    )
    b1 = cur.lastrowid

    cur.execute(
        """INSERT INTO bookings (
            booking_code, customer_id, worker_id, service_id, category, service_title,
            description, scheduled_date, scheduled_time, address, proposed_budget, agreed_price,
            status, payment_status, payment_method
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        ("SM-2026-102", cust1, w_plum, srv_plum, "Plumber", "Concealed Tap & Flush Valve Repair",
         "Master bathroom shower diverter leaking continuously behind wall plate.",
         "2026-12-03", "04:00 PM", "Flat 302, Gulmohar Residency, Kothrud, Pune", 450, 450, "Paid", "Paid", "Wallet"),
    )
    b2 = cur.lastrowid

    cur.execute(
        """INSERT INTO bookings (
            booking_code, customer_id, worker_id, service_id, category, service_title,
            description, scheduled_date, scheduled_time, address, proposed_budget, agreed_price,
            status, payment_status, payment_method
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        ("SM-2026-103", cust2, w_carp, srv_carp, "Carpenter", "Modular Wardrobe Hinge & Channel Alignment",
         "Two wardrobe doors sagging and bottom drawer channel jammed.",
         "2026-12-08", "11:00 AM", "B-14, Emerald Park, Baner Road, Pune", 550, 550, "Accepted", "Unpaid", ""),
    )
    b3 = cur.lastrowid

    # Quotations on b1
    cur.execute(
        "INSERT INTO quotations (booking_id, sender_id, sender_role, amount, message, status) VALUES (?, ?, ?, ?, ?, ?)",
        (b1, w_elec, "worker", 550, "Includes full thermal check of 8 MCBs and neutral busbar tightening. Spare 32A MCB extra only if burnt.", "Countered"),
    )
    cur.execute(
        "INSERT INTO quotations (booking_id, sender_id, sender_role, amount, message, status) VALUES (?, ?, ?, ?, ?, ?)",
        (b1, cust1, "customer", 480, "Could we settle at ₹480 for the inspection and tightening? Parts will be paid separately at actual bill.", "Pending"),
    )

    # Messages
    cur.execute(
        "INSERT INTO messages (booking_id, sender_id, receiver_id, content, is_read) VALUES (?, ?, ?, ?, 1)",
        (b1, cust1, w_elec, "Namaste Rajesh ji, I have sent a service request for our tripping MCB panel in Kothrud."),
    )
    cur.execute(
        "INSERT INTO messages (booking_id, sender_id, receiver_id, content, is_read) VALUES (?, ?, ?, ?, 0)",
        (b1, w_elec, cust1, "Namaste Aarav ji, I saw your counter-offer of ₹480. Let me check my 10:30 AM slot and confirm shortly."),
    )

    # Reviews (two-way on b2)
    cur.execute(
        "INSERT INTO reviews (booking_id, reviewer_id, reviewee_id, reviewer_role, rating, comment) VALUES (?, ?, ?, ?, ?, ?)",
        (b2, cust1, w_plum, "customer", 5, "Suresh arrived right on time, diagnosed the diverter O-ring without breaking a single tile, and charged exact quoted ₹450."),
    )
    cur.execute(
        "INSERT INTO reviews (booking_id, reviewer_id, reviewee_id, reviewer_role, rating, comment) VALUES (?, ?, ?, ?, ?, ?)",
        (b2, w_plum, cust1, "worker", 5, "Clear problem description and prompt digital wallet settlement upon completion."),
    )

    # Transactions
    cur.execute(
        "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (wallet_by_uid[cust1], cust1, None, "Credit", 3950.0, "Added cooperative wallet balance via UPI Test", "TXN-INIT-9001"),
    )
    cur.execute(
        "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (wallet_by_uid[cust1], cust1, b2, "Debit", 450.0, "Paid Booking SM-2026-102 (Suresh Patil - Plumber)", "TXN-BOOK-102"),
    )
    cur.execute(
        "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (wallet_by_uid[w_plum], w_plum, b2, "Credit", 450.0, "Direct worker payout for Booking SM-2026-102 (0% hidden fee)", "TXN-PAY-102"),
    )

    # Community Jobs
    comm1 = id_by_email["community@sewamitra.in"]
    comm2 = id_by_email["school.community@sewamitra.in"]
    cur.execute(
        """INSERT INTO community_jobs (
            community_id, title, category, description, location,
            workers_needed, workers_assigned, budget_total, deadline_date, status, progress_percent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (comm1, "Solar Pathway Lighting & Garden Revitalization (Wing A-D)", "Electrician",
         "Install 14 solar LED garden bollards and prune central courtyard beds across 4 residential wings.",
         "Greenfield Heights, Baner, Pune", 4, 2, 18500, "2026-12-20", "In Progress", 45),
    )
    cj1 = cur.lastrowid

    cur.execute(
        """INSERT INTO community_jobs (
            community_id, title, category, description, location,
            workers_needed, workers_assigned, budget_total, deadline_date, status, progress_percent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (comm2, "Classroom Bench Refurbishment & Ceiling Fan Servicing", "Carpenter",
         "Repair 45 wooden student desks, tighten bolts, and clean/oil 28 classroom ceiling fans before winter term.",
         "Sahyadri Vidyalaya Campus, Kothrud, Pune", 3, 1, 14000, "2026-12-28", "Recruiting", 15),
    )
    cj2 = cur.lastrowid

    cur.execute(
        "INSERT INTO community_job_assignments (community_job_id, worker_id, proposed_rate, note, status) VALUES (?, ?, ?, ?, ?)",
        (cj1, w_elec, 4800, "Handling 14 solar bollard wiring & earthing stakes.", "Assigned"),
    )
    cur.execute(
        "INSERT INTO community_job_assignments (community_job_id, worker_id, proposed_rate, note, status) VALUES (?, ?, ?, ?, ?)",
        (cj1, id_by_email["kavita.worker@sewamitra.in"], 4200, "Courtyard pruning and drip line installation.", "Assigned"),
    )
    cur.execute(
        "INSERT INTO community_job_assignments (community_job_id, worker_id, proposed_rate, note, status) VALUES (?, ?, ?, ?, ?)",
        (cj2, w_carp, 5200, "Available with 2 assistants for bench joinery.", "Assigned"),
    )

    # Verification documents
    cur.execute(
        "INSERT INTO verification_documents (worker_id, doc_type, doc_number_masked, file_path, status, reviewer_note) VALUES (?, ?, ?, ?, ?, ?)",
        (w_elec, "Aadhaar + Wireman License", "XXXX-XXXX-4821", "/src/assets/images/worker_electrician_1796478970423.jpg", "Verified", "Government wireman license & Aadhaar matched."),
    )
    cur.execute(
        "INSERT INTO verification_documents (worker_id, doc_type, doc_number_masked, file_path, status, reviewer_note) VALUES (?, ?, ?, ?, ?, ?)",
        (id_by_email["deepak.worker@sewamitra.in"], "Driving License (LMV)", "MH12-XXXX-9034", "/src/assets/images/worker_plumber_1796478971089.jpg", "Pending", "Awaiting admin verification check."),
    )

    # Notifications
    cur.execute(
        "INSERT INTO notifications (user_id, title, message, category, link_url) VALUES (?, ?, ?, ?, ?)",
        (cust1, "Quotation Update on SM-2026-101", "Rajesh Kamble reviewed your counter-offer of ₹480 for MCB diagnostics.", "Booking", f"/bookings?id={b1}"),
    )
    cur.execute(
        "INSERT INTO notifications (user_id, title, message, category, link_url) VALUES (?, ?, ?, ?, ?)",
        (w_elec, "New Counter-Offer Received", "Aarav Deshmukh proposed ₹480 on Booking SM-2026-101.", "Quotation", f"/bookings?id={b1}"),
    )

    # Sample complaint for Admin & Safety showcase
    cur.execute(
        """INSERT INTO complaints (ticket_code, reporter_id, against_user_id, booking_id, subject, category, description, severity, status, resolution_note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        ("CMP-2026-011", cust2, None, None, "Clarification on Weekend Plumbing Surcharge", "Pricing Dispute",
         "Wanted to verify whether cooperative workers charge extra on Sunday evenings before confirming quote.",
         "Resolved" if False else "Normal", "Resolved", "Explained transparent worker-set pricing policy; surcharge only applies if explicitly quoted upfront."),
    )

    conn.commit()
