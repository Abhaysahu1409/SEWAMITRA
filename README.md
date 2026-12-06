# SEWAMITRA — Cooperative Gig Services Platform

SEWAMITRA is a cooperative gig services platform connecting households, independent local workers, housing communities, and local supply businesses with transparent pricing, direct negotiations, digital wallet escrow/payouts, and two-way trust verification.

## Technology Stack

- **Frontend**: HTML5, CSS3, Vanilla JavaScript
- **Templates**: Jinja2
- **Backend**: Python 3.11+, Flask, Flask-SocketIO (plus Node/Express Nunjucks live preview bridge in AI Studio)
- **Database**: SQLite (`sewamitra.db`, schema in `schema.sql`)

## Project Structure

- `app.py` — Flask application factory, session loader, and Socket.IO setup
- `config.py` — Environment configuration
- `auth.py` — Scrypt password hashing, CSRF checks, role-based access decorators
- `database.py` — SQLite schema initialization and realistic cooperative demo seeding
- `schema.sql` — Full 18-table relational SQLite schema
- `routes/` — Modular Flask blueprints (`main.py`, `auth_routes.py`, `api_routes.py`)
- `templates/` — All 20 Jinja2 HTML5 templates extending `base.html`
- `static/css/style.css` — Custom CSS3 design system
- `static/js/app.js` — Vanilla JavaScript DOM interactions, modals, filters, negotiations, and Razorpay Test Mode flow

## Local Python Flask Installation & Run

```bash
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
python app.py
```

Open `http://127.0.0.1:5000` in your browser.

## Sample Demo Accounts

All seeded demo accounts use the password **`Demo@1234`**:

- **Customer**: `customer@sewamitra.in`
- **Worker (Electrician)**: `rajesh.worker@sewamitra.in`
- **Worker (Plumber)**: `suresh.worker@sewamitra.in`
- **Community (Housing Society)**: `community@sewamitra.in`
- **Local Business**: `business@sewamitra.in`

For **Administrator** access, visit `/login` and use the **First-Run Admin Setup** form (or set `ADMIN_PASSCODE` in environment secrets) to claim the coordinator account on your local instance.
