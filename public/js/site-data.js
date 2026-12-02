/* =============================================================================
   Lash by Rita — business content, in one place.

   Edit this file to change contact details, add portfolio photos, reviews or
   social links. The page fills itself in from here.

   IMPORTANT: prices here are for DISPLAY only. The server (server/app.py,
   SERVICES) decides what a booking costs. If you change a price, change it in
   both places.
   ========================================================================== */
window.LASHBYRITA = Object.freeze({
  business: {
    name: "Lash by Rita",
    phoneDisplay: "0703 883 3634",
    phoneIntl: "+2347038833634",   // used for tel: links
    whatsapp: "2347038833634",     // wa.me number, digits only
    location: "Bingham & Kaduna",
  },

  /* Where Rita does lashes. Clients pick one when they book. Must match
     server/app.py (LOCATIONS). */
  locations: {
    bingham: { name: "Bingham" },
    kaduna: { name: "Kaduna" },
  },

  services: {
    classic: { name: "Classic", price: 2500 },
    hybrid: { name: "Hybrid", price: 3000 },
  },

  /* Booking rules shown in the calendar. Must match server/app.py. */
  booking: {
    hours: ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00"],
    windowDays: 21,
    closedWeekdays: [0], // 0 = Sunday
    timeZone: "Africa/Lagos",
  },

  /* Portfolio. Put photos in public/assets/images/ and list them here.
     `thumb` is a smaller copy for the grid (optional). Use real client work
     only, with the client's permission. */
  gallery: [
    { src: "/assets/images/lash-set-1.jpg", thumb: "/assets/images/lash-set-1-sm.jpg", alt: "Full, wispy lash set on a brown eye, open", caption: "Soft & wispy" },
    { src: "/assets/images/lash-set-2.jpg", thumb: "/assets/images/lash-set-2-sm.jpg", alt: "Textured lash set with longer spikes, side view", caption: "Textured & full" },
  ],

  /* Before-and-after pairs. Leave empty until real photos exist; the section
     stays hidden while empty. Example:
     { before: "/assets/images/ba-1-before.jpg", after: "/assets/images/ba-1-after.jpg", alt: "Hybrid set, before and after" } */
  beforeAfter: [],

  /* Real client reviews only, with permission. The section stays hidden while
     this list is empty. Example:
     { quote: "Best lashes I've had!", name: "Amaka", service: "Hybrid" } */
  testimonials: [],

  /* Social profile URLs. Leave "" to hide an icon. */
  socials: {
    instagram: "",
    tiktok: "",
  },
});
