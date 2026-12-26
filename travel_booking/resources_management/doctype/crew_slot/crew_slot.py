import frappe
from frappe.model.document import Document
from frappe.utils import getdate, nowdate
from dateutil.parser import parse
from datetime import datetime, timedelta


class CrewSlot(Document):
    # begin: auto-generated types
    # This code is auto-generated. Do not modify anything in this block.

    from typing import TYPE_CHECKING

    if TYPE_CHECKING:
        from frappe.types import DF
        from travel_booking.resources_management.doctype.crew_allocation.crew_allocation import CrewAllocation

        batch: DF.Link | None
        crew_allocations: DF.Table[CrewAllocation]
        current_crew: DF.Int
        end_date: DF.Date
        max_crew: DF.Int
        notes: DF.SmallText
        start_date: DF.Date
        status: DF.Literal["Planned", "Confirmed", "Cancelled", "Completed"]
        trip_departure: DF.Data | None
        travel_date: DF.Link | None
        trip_name: DF.Data | None
        trip_return: DF.Data | None
    # end: auto-generated types

    def validate(self):
        """Main validation entry point"""
        self.validate_anchors()
        self.validate_dates()
        self.validate_capacity()
        self.validate_crew_conflicts()
        self.auto_update_status()
        self.calculate_current_crew()

    def validate_anchors(self):
        """Slot mesti berpaut pada SESUATU: Travel Batch (keseluruhan
        batch) atau Travel Date (satu tarikh pergi). Slot batch tanpa
        tarikh mewarisi julat tarikh batch secara automatik."""
        if self.batch:
            window = frappe.db.get_value(
                "Travel Batch", self.batch,
                ["start_date", "end_date"], as_dict=True)
            if not window:
                frappe.throw(f"Travel Batch {self.batch} not found")
            if not self.start_date:
                self.start_date = window.start_date
            if not self.end_date:
                self.end_date = window.end_date
        elif not self.travel_date:
            frappe.throw(
                "Crew Slot needs an anchor: set Travel Batch or Travel Date."
            )
        elif not self.start_date or not self.end_date:
            # Anchor Travel Date tanpa tarikh — warisi julat tarikh TD.
            td = frappe.db.get_value(
                "Travel Date", self.travel_date,
                ["departure_date", "return_date"], as_dict=True)
            if td:
                self.start_date = self.start_date or td.departure_date
                self.end_date = self.end_date or (td.return_date or td.departure_date)

    def validate_dates(self):
        """Validate date logic"""
        if not self.start_date or not self.end_date:
            return

        start = getdate(self.start_date)
        end = getdate(self.end_date)

        if start > end:
            frappe.throw("Start Date must be before End Date")

    def validate_capacity(self):
        """Validate crew capacity"""
        max_crew = self.max_crew or 1
        current_count = len(self.crew_allocations or [])

        if current_count > max_crew:
            frappe.throw(
                f"Slot capacity exceeded! Maximum crew allowed: {max_crew}, "
                f"but you have {current_count} allocations."
            )

    def validate_crew_conflicts(self):
        """
        CRITICAL VALIDATION: Check each crew is not assigned to overlapping slots.
        This prevents double-booking of crew members.
        """
        if not self.crew_allocations:
            return

        # SECURITY (P1/C3 — TOCTOU): Lock baris Crew untuk setiap allocation
        # sebelum semakan konflik — dua slot bertindih boleh save serentak
        # dan kedua-dua lulus semakan "tiada konflik" (double-booking crew).
        # SELECT ... FOR UPDATE menyusun save untuk crew yang sama (corak
        # sama dengan gate overbooking trip di api/booking_engine.py).
        for alloc in self.crew_allocations:
            if alloc.crew:
                frappe.db.sql(
                    "SELECT name FROM `tabCrew` WHERE name = %s FOR UPDATE",
                    alloc.crew,
                )

        # PERF (P2/W3): SEMUA slot bertindih + SEMUA allocation disemak
        # dalam 2 query (dulu: per-allocation × per-slot = N+1). Syarat
        # overlap sama untuk semua allocation — query sekali cukup.
        crews = [a.crew for a in self.crew_allocations if a.crew]
        if not crews:
            return

        conflicting_slots = frappe.get_all(
            "Crew Slot",
            filters={
                "name": ["!=", self.name],  # Exclude current slot
                "status": ["!=", "Cancelled"],  # Exclude cancelled slots
                # Overlap condition:
                # Existing slot starts before or on current end date AND
                # Existing slot ends after or on current start date
                "start_date": ["<=", self.end_date],
                "end_date": [">=", self.start_date],
            },
            fields=["name", "start_date", "end_date", "status"],
        )
        if not conflicting_slots:
            return

        occupied = frappe.get_all(
            "Crew Allocation",
            filters={
                "parent": ["in", [s.name for s in conflicting_slots]],
                "parenttype": "Crew Slot",
                "crew": ["in", crews],
            },
            fields=["parent", "crew"],
        )
        occupied_pairs = {(a.parent, a.crew) for a in occupied}

        for alloc in self.crew_allocations:
            if not alloc.crew:
                continue
            for slot in conflicting_slots:
                if (slot.name, alloc.crew) in occupied_pairs:
                    crew_name = alloc.crew_name or frappe.get_value("Crew", alloc.crew, "crew_name")
                    frappe.throw(
                        f"<b>Conflict Detected!</b><br><br>"
                        f"Crew <b>{crew_name}</b> is already assigned to "
                        f"Slot <b>{slot.name}</b> ({slot.start_date} to {slot.end_date}).<br><br>"
                        f"A crew member cannot be in two slots at the same time. "
                        f"Please adjust the dates or select a different crew member."
                    )

    def auto_update_status(self):
        """Auto-update status based on business rules"""
        if self.status == "Cancelled":
            return  # Manual override

        today = getdate(nowdate())

        # Rule 1: Auto-complete if end date has passed
        if self.end_date and getdate(self.end_date) < today:
            self.status = "Completed"
            return

        # Rule 2: Auto-confirm if all allocations are confirmed
        if self.crew_allocations and len(self.crew_allocations) > 0:
            all_confirmed = all(
                alloc.allocation_status == "Confirmed"
                for alloc in self.crew_allocations
                if alloc.allocation_status != "Replaced"
            )
            if all_confirmed and self.status == "Planned":
                self.status = "Confirmed"

    def calculate_current_crew(self):
        """Calculate and set current crew count from child table"""
        if self.crew_allocations:
            # Count non-replaced allocations
            active_allocations = [
                alloc
                for alloc in self.crew_allocations
                if alloc.allocation_status != "Replaced"
            ]
            self.current_crew = len(active_allocations)
        else:
            self.current_crew = 0

    def before_save(self):
        """Auto-populate fields before saving"""
        self.calculate_current_crew()

    def on_update(self):
        """After save actions"""
        # If slot is cancelled, cascade cancel all allocations
        if self.status == "Cancelled":
            self.cancel_all_allocations()

    def cancel_all_allocations(self):
        """Cancel all allocations when slot is cancelled"""
        if not self.crew_allocations:
            return

        for alloc in self.crew_allocations:
            if alloc.allocation_status != "Cancelled":
                alloc.allocation_status = "Cancelled"
                alloc.save()


def check_crew_availability(crew_id, start_date, end_date, exclude_slot=None):
    """
    Utility function to check if a crew member is available for a given date range.
    Can be called from API or other doctypes.

    Args:
        crew_id: Crew document name
        start_date: Start date string (YYYY-MM-DD)
        end_date: End date string (YYYY-MM-DD)
        exclude_slot: Optional slot name to exclude from conflict check

    Returns:
        dict with 'available' (bool) and 'conflicts' (list)
    """
    filters = {
        "status": ["!=", "Cancelled"],
        "start_date": ["<=", end_date],
        "end_date": [">=", start_date],
    }

    if exclude_slot:
        filters["name"] = ["!=", exclude_slot]

    # Find overlapping slots
    overlapping_slots = frappe.get_all(
        "Crew Slot",
        filters=filters,
        fields=["name", "start_date", "end_date", "status"],
    )

    conflicts = []
    for slot in overlapping_slots:
        # Check if crew is in this slot
        crew_in_slot = frappe.get_all(
            "Crew Allocation",
            filters={
                "parent": slot.name,
                "parenttype": "Crew Slot",
                "crew": crew_id,
            },
            limit=1,
        )

        if crew_in_slot:
            conflicts.append({
                "slot_name": slot.name,
                "start_date": str(slot.start_date),
                "end_date": str(slot.end_date),
                "status": slot.status,
            })

    return {
        "available": len(conflicts) == 0,
        "conflicts": conflicts,
    }
