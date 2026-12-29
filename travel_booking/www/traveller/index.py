# travel_booking/www/traveller/index.py
# Login page controller — serves /traveller

import frappe

from travel_booking.api._helpers import (
    get_customer_by_email,
    get_session_email,
    has_on_behalf_role,
)


def get_context(context):
    """Prepare context for login page.

    - If user is logged in: redirect to bookings (already authenticated).
    - If guest or no customer link: show login form (or account issue view).
    """
    context.no_cache = 1
    context.site_name = frappe.get_cached_value(
        "Travel Settings", None, "site_name"
    ) or "Rarecation"

    # Check if session expired flag was set by JS
    try:
        import json
        from travel_booking.www.traveller._guard import get_query_param
        # We'll pass session_expired as a template var from JS redirect detection
    except Exception:
        pass

    context.session_expired = False
    context.account_issue = False
    context.page_data = {"csrf_token": ""}

    # Check if already logged in → redirect to bookings
    user = frappe.session.user
    if user and user != "Guest":
        # Customer role ATAU manager on-behalf (role dalam Travel Settings
        # > On-Behalf Booking Roles) ATAU rekod Customer dipautkan pada
        # emel akaun ini = akses portal. Tiada ketiga-tiganya = "under
        # review" — selari dengan guard_context()/_guard.py. Rekod Customer
        # dikira supaya akaun customer sebenar yang tercipta tanpa role
        # (cth dicipta manual di Desk) tidak terkunci di skrin ni.
        try:
            has_customer_record = bool(
                get_customer_by_email(get_session_email(user) or user)
            )
            if (
                "Customer" in frappe.get_roles(user)
                or has_on_behalf_role(user)
                or has_customer_record
            ):
                frappe.local.flags.redirect_location = "/traveller/bookings"
                raise frappe.Redirect
            else:
                # Logged in but no Traveller role / Customer → under review
                context.account_issue = True
                context.page_data = {
                    "csrf_token": frappe.sessions.get_csrf_token()
                    if frappe.session.user != "Guest" else ""
                }
        except frappe.Redirect:
            raise
        except Exception:
            # If check fails, just show normal login
            pass
    else:
        # Guest user — provide empty CSRF (login doesn't need it until POST)
        context.page_data = {"csrf_token": ""}
