// Addresses found in public/ that the patient route guard does not allow as written, with the reason each
// one is acceptable (see tests/unit/PortalApiAddresses.test.js). Sorted on 17 December 2026 by reading
// every caller. Reasons:
//   public       the call sends no login, so the patient guard does not apply
//   prefix       a base the page extends; the full addresses it builds are allowed
//   unused page  test or prototype page, or a helper nothing calls
//   known bug    a patient page calls it with a login and the server refuses it; reported, not yet fixed
const prefix = note => ({ reason: 'prefix', note });
const open = note => ({ reason: 'public', note });
const unused = note => ({ reason: 'unused page', note });
const bug = note => ({ reason: 'known bug', note });

module.exports = {
    '/api/sunday-appointments': prefix('booking pages add /sundays, /available, /book (all allowed)'),
    '/api/sunday-appointments/': prefix('home and Siapkan Kunjungan add <id>/confirm-attendance or <id>/cancel (allowed)'),
    '/api/patient/pre-anamnesa/': prefix('followed by the booking id or "pending" (allowed)'),
    '/api/patient/pre-anamnesa/x1': prefix('same address with the id filled in; the scan adds a second placeholder'),
    '/api/community-chat': prefix('pesan.html builds paths with a helper; paths not checked one by one'),
    '/api/community-chatx1': prefix('community-chat.html builds paths with a helper; paths not checked one by one'),
    '/api/patient-billing': prefix('patient-billing.html adds /my-bills, /<id>/details, /<id>/create-payment (allowed)'),
    '/api/patient/checkup-prepay': prefix('prepay, bill modal and saldo pages add their own paths; covered by patientRouteAccess.test.js'),
    '/api/patient/premium': prefix('patient-premium.js adds /plans, /status, /checkout, /orders/<ref>'),
    '/api/patient-workdesk': prefix('patient-my-corner.js adds /layout, /public-settings, /reset'),
    '/api/support-chat': prefix('support-chat.js adds /sessions paths'),
    '/api/birth-classes': prefix('kelas-persalinan-public.js adds /sessions/public and /register (allowed)'),
    '/api/patients': prefix('login pages add /login, /verify, /profile, /auth/google (allowed); two other paths are listed below'),

    '/api/patients/vapid-key': open('push key is fetched without a login'),
    '/api/patients/forgot-password': open('legacy login page asks for a reset link before login'),
    '/api/auth/forgot-password': open('password reset is used before login'),
    '/api/auth/reset-password': open('password reset is used before login'),
    '/api/auth/register': open('only an example in a comment of api-service.js'),
    '/api/patient-demo/exchange': open('demo login exchanges its code before any patient login exists'),
    '/api/public-polls/': open('public poll page, no login sent'),
    '/api/public/checkup-estimates': open('landing page price list, no login sent'),

    '/api/ai/detect-category': unused('test-ai-demo.html, linked from nowhere'),
    '/api/ai/interview/questions': unused('test-ai-demo.html, linked from nowhere'),
    '/api/ai/interview/process': unused('test-ai-demo.html, linked from nowhere'),
    '/api/patient-documents': unused('prototype-modern-ui.html, linked from nowhere'),
    '/api/patient/profile': unused('only an example in a comment of patient-utils.js'),
    '/api/patients/me': unused('getCurrentUser in patient-utils.js; initPage, its only caller, is called by no page'),

    '/api/patient-questions/x1/reply': bug('tanya-dokter.html shows a reply box on every open thread; POST is refused and no patient route exists (only /staff/:id/reply)'),
    '/api/patients/update-birthdate': bug('complete-birthdate.html sends the patient login; the route exists in patients-auth.js but is not allowed by the guard'),
    '/api/subscriptions/status': bug('subscription.html (linked from gallery-kenangan.html) sends the patient login; /api/subscriptions is not allowed for patients'),
    '/api/subscriptions/create': bug('subscription.html sends the patient login; /api/subscriptions is not allowed for patients'),
    '/api/subscriptions/check/x1': bug('subscription-success.html sends the patient login; /api/subscriptions is not allowed for patients'),
    '/api/auth/me': bug('feedback.html and identitas-awal.html load the staff login module vps-auth-v2.js; refused for a patient login'),
    '/api/users/x1/permissions': bug('same staff login module on feedback.html and identitas-awal.html; refused for a patient login')
};
