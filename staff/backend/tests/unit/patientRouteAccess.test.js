const {
    isPatientAllowedRoute,
    isPatientAuthBootstrapRoute
} = require('../../security/patientRouteAccess');

describe('patient route access policy', () => {
    test.each([
        ['GET', '/api/patients/profile'],
        ['GET', '/api/patients/profile?_t=123'],
        ['PUT', '/api/patients/profile/'],
        ['GET', '/api/patients/pregnancy-tracker'],
        ['POST', '/api/patient/birth-self-report'],
        ['GET', '/api/patient-intake/my-intake'],
        ['PUT', '/api/patient-intake/my-intake'],
        ['GET', '/api/patient-documents/my-documents'],
        ['GET', '/api/patient-documents/42/content'],
        ['POST', '/api/patient-documents/42/view'],
        ['GET', '/api/patient-documents/share/opaque-share-token'],
        ['GET', '/api/patient-questions/can-ask'],
        ['GET', '/api/patient-questions/question-1'],
        ['POST', '/api/patient-questions'],
        ['GET', '/api/sunday-appointments/available?date=2026-09-27'],
        ['POST', '/api/sunday-appointments/42/confirm-attendance'],
        ['PUT', '/api/sunday-appointments/42/cancel'],
        ['GET', '/api/hospital-appointments/patient'],
        ['POST', '/api/polls/patient/9/vote'],
        ['GET', '/api/fertility-calendar/calendar-data'],
        ['DELETE', '/api/fertility-calendar/intercourse/2026-09-23'],
        ['POST', '/api/kick-counter/kick'],
        ['PUT', '/api/contraction-timer/session/7/end'],
        ['GET', '/api/tanya-subscriptions/payment/order-7'],
        ['GET', '/api/patient/premium/plans'],
        ['GET', '/api/patient/premium/status'],
        ['POST', '/api/patient/premium/checkout'],
        ['GET', '/api/patient/premium/orders/PRM-11111111-2222-3333-4444-555555555555'],
        ['GET', '/api/patient/checkup-prepay/status'],
        ['POST', '/api/patient/checkup-prepay/checkout'],
        ['GET', '/api/patient/checkup-prepay/orders/DPK-11111111-2222-3333-4444-555555555555'],
        ['GET', '/api/patient/checkup-prepay/suggestion?date=2026-11-29&category=obstetri'],
        ['GET', '/api/patient/checkup-prepay/saldo'],
        ['GET', '/api/patient/checkup-prepay/topup-fees'],
        ['POST', '/api/patient/checkup-prepay/topup-checkout'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/checkout'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700/additional/5'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/additional/5/checkout'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/cash'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/additional/5/cash'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/saldo'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/additional/5/saldo'],
        ['GET', '/api/patient/visits'],
        ['GET', '/api/patient/visits/DRD1700/bill'],
        ['GET', '/api/patient/visits/DRD1700/invoice'],
        ['GET', '/api/patient/visits/DRD1700/additional/5/invoice'],
        ['POST', '/api/patient/checkup-prepay/refund-requests'],
        ['POST', '/api/patient/checkup-prepay/refund-requests/12/cancel'],
        ['GET', '/api/patient/pregnancy-report/status'],
        ['POST', '/api/patient/pregnancy-report'],
        ['GET', '/api/patient/pregnancy-tracker/details'],
        ['PUT', '/api/patient/pregnancy-tracker/pre-weight'],
        ['GET', '/api/patient/emergency-card'],
        ['POST', '/api/patient/emergency-card/link'],
        ['DELETE', '/api/patient/emergency-card/link'],
        ['POST', '/api/emergency-card/open'],
        ['GET', '/api/patient/gyn-cards'],
        ['POST', '/api/patient/health-events'],
        ['PUT', '/api/patient/health-events/12'],
        ['DELETE', '/api/patient/health-events/12'],
        ['GET', '/api/patient/whatsapp-consent'],
        ['PUT', '/api/patient/whatsapp-consent'],
        ['POST', '/api/patient-billing/bill-7/create-payment'],
        ['GET', '/api/announcements/active'],
        ['POST', '/api/announcements/9/like'],
        ['GET', '/api/articles/9'],
        ['POST', '/api/articles/9/like'],
        ['GET', '/api/community-chat/rooms'],
        ['POST', '/api/community-chat/rooms/general/messages'],
        ['GET', '/api/community-chat/unread'],
        ['GET', '/api/community-chat/inbox'],
        ['POST', '/api/community-chat/inbox/start'],
        ['POST', '/api/support-chat/sessions'],
        ['POST', '/api/patient-feedback'],
        ['GET', '/api/patient-workdesk/layout'],
        ['PUT', '/api/patient-workdesk/public-settings'],
        ['GET', '/api/billings/my-billings'],
        ['GET', '/api/billings/99/details'],
        ['GET', '/api/practice-schedules'],
        ['GET', '/api/sunday-clinic/queue/public'],
        ['POST', '/api/guest-activity']
    ])('allows patient operation %s %s', (method, url) => {
        expect(isPatientAllowedRoute(method, url)).toBe(true);
    });

    test.each([
        ['GET', '/api/sunday-clinic/queue/preview'],
        ['GET', '/api/patients'],
        ['GET', '/api/patients/all'],
        ['GET', '/api/patients/other-patient-id'],
        ['PUT', '/api/patients/other-patient-id'],
        ['GET', '/api/patient-intake'],
        ['GET', '/api/patient-intake/submission-1'],
        ['GET', '/api/patient-documents/by-patient/other-patient-id'],
        ['POST', '/api/patient-documents/42/create-share-link'],
        ['GET', '/api/patient-documents/file/private-key.pdf'],
        ['GET', '/api/patient-questions/staff/all'],
        ['GET', '/api/support-chat/staff/pending'],
        ['POST', '/api/polls/staff/create'],
        ['GET', '/api/sunday-appointments/list'],
        ['PUT', '/api/sunday-appointments/42/status'],
        ['POST', '/api/sunday-appointments/42/start-clinic-record'],
        ['POST', '/api/usg-photos/upload'],
        ['GET', '/api/community-chat/admin/patient-users'],
        ['POST', '/api/community-chat/rooms/direct'],
        ['GET', '/api/community-chat/rooms/general/moderators'],
        ['POST', '/api/community-chat/rooms/direct'],
        ['PUT', '/api/community-chat/rooms/general/moderators'],
        ['POST', '/api/community-chat/rooms/direct-room/archive'],
        ['POST', '/api/articles'],
        ['GET', '/api/articles/admin/all'],
        ['GET', '/api/announcements'],
        ['POST', '/api/birth-classes/sessions'],
        ['GET', '/api/registration-codes'],
        ['GET', '/api/guest-activity'],
        ['GET', '/api/app-version/logs'],
        ['POST', '/api/app/version'],
        ['GET', '/api/sunday-clinic/patient-visits/other-patient-id'],
        ['POST', '/api/tanya-subscriptions/webhook'],
        ['POST', '/api/tanya-subscriptions/simulate-payment'],
        ['POST', '/api/patient/premium/plans'],
        ['GET', '/api/patient/premium/checkout'],
        ['POST', '/api/patient/premium/orders/PRM-1'],
        ['DELETE', '/api/patient/premium/orders/PRM-1'],
        ['GET', '/api/patient/premium/admin/orders'],
        ['PUT', '/api/patient/emergency-card'],
        ['GET', '/api/patient/emergency-card/link'],
        ['POST', '/api/patient/emergency-card/link/extra'],
        ['GET', '/api/emergency-card/open'],
        ['POST', '/api/patient/gyn-cards'],
        ['GET', '/api/patient/health-events'],
        ['PUT', '/api/patient/health-events'],
        ['DELETE', '/api/patient/health-events/abc'],
        ['GET', '/api/patient/checkup-prepay/checkout'],
        ['POST', '/api/patient/checkup-prepay/status'],
        ['DELETE', '/api/patient/checkup-prepay/orders/DPK-1'],
        ['GET', '/api/patient/checkup-prepay/admin/ledger'],
        ['POST', '/api/patient/checkup-prepay/suggestion'],
        ['POST', '/api/patient/checkup-prepay/saldo'],
        ['GET', '/api/patient/checkup-prepay/refund-requests'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700/other'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700/checkout'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/other'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700/cash'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/additional/abc/cash'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/additional/abc/saldo'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700/additional/abc'],
        ['POST', '/api/patient/checkup-prepay/bill/DRD1700/additional/5'],
        ['GET', '/api/patient/checkup-prepay/bill/DRD1700/additional/5/checkout'],
        ['POST', '/api/patient/visits'],
        ['GET', '/api/patient/visits/DRD1700'],
        ['DELETE', '/api/patient/visits/DRD1700/bill'],
        ['POST', '/api/patient/visits/DRD1700/invoice'],
        ['GET', '/api/patient/visits/DRD1700/additional/abc/invoice'],
        ['GET', '/api/patient/visits/DRD1700/additional/5'],
        ['GET', '/api/patient/checkup-prepay/topup-other'],
        ['POST', '/api/patient/checkup-prepay/topup-other'],
        ['POST', '/api/patient/checkup-prepay/topup-fees'],
        ['GET', '/api/patient/checkup-prepay/topup-checkout'],
        ['POST', '/api/patient/checkup-prepay/refund-requests/abc/cancel'],
        ['POST', '/api/patient/checkup-prepay/refund-requests/12/approve'],
        ['POST', '/api/patient/pregnancy-report/status'],
        ['GET', '/api/patient/pregnancy-report'],
        ['DELETE', '/api/patient/pregnancy-report'],
        ['GET', '/api/patient/pregnancy-tracker/other'],
        ['POST', '/api/patient/pregnancy-tracker/details'],
        ['DELETE', '/api/patient/whatsapp-consent'],
        ['POST', '/api/patient/whatsapp-consent'],
        ['GET', '/api/patient/pregnancy-tracker/pre-weight'],
        ['POST', '/api/webhooks/duitku/callback'],
        ['GET', '/api/polls/staff/list']
    ])('denies staff operation %s %s', (method, url) => {
        expect(isPatientAllowedRoute(method, url)).toBe(false);
    });

    test('does not allow a valid path with the wrong method', () => {
        expect(isPatientAllowedRoute('DELETE', '/api/announcements/9/like')).toBe(false);
        expect(isPatientAllowedRoute('POST', '/api/patients/profile')).toBe(false);
        expect(isPatientAllowedRoute('GET', '/api/patient-feedback')).toBe(false);
    });

    test.each([
        ['POST', '/api/auth/patient-login'],
        ['POST', '/api/registration-codes/validate'],
        ['POST', '/api/patients/register'],
        ['POST', '/api/patients/login'],
        ['POST', '/api/patients/auth/google'],
        ['POST', '/api/patients/google-auth-code'],
        ['POST', '/api/patients/review-login']
    ])('recognizes patient bootstrap operation %s %s', (method, url) => {
        expect(isPatientAuthBootstrapRoute(method, url)).toBe(true);
    });

    test('bootstrap matching is exact and method-aware', () => {
        expect(isPatientAuthBootstrapRoute('GET', '/api/patients/login')).toBe(false);
        expect(isPatientAuthBootstrapRoute('POST', '/api/patients/login/anything')).toBe(false);
        expect(isPatientAuthBootstrapRoute('GET', '/api/patients/review-login')).toBe(false);
        expect(isPatientAuthBootstrapRoute('POST', '/api/patients/review-login/reset')).toBe(false);
    });

    test('every patient checkup-prepay route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-checkup-prepay.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBeGreaterThan(0);
        for (const [, method, route] of routes) {
            const url = '/api/patient/checkup-prepay' + route.replace(':orderRef', 'DPK-11111111-2222-3333-4444-555555555555').replace(':id', '12');
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
    });

    test('every patient notifications route is reachable by a patient token (pop up included)', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-notifications.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.map(([, method, route]) => method + ' ' + route)).toEqual(expect.arrayContaining([
            'get /popup-pending',
            'post /:id/dismiss-popup'
        ]));
        for (const [, method, route] of routes) {
            const url = '/api/patient-notifications' + (route === '/' ? '' : route.replace(':id', '12'));
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
    });

    test('every patient pregnancy-report route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-pregnancy-report.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBeGreaterThan(0);
        for (const [, method, route] of routes) {
            const url = '/api/patient/pregnancy-report' + (route === '/' ? '' : route);
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
    });

    test('every patient visits route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-visits.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBeGreaterThan(0);
        for (const [, method, route] of routes) {
            const url = '/api/patient/visits' + (route === '/' ? '' : route.replace(':mrId', 'DRD1700').replace(':id', '5'));
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
    });

    test('every patient pregnancy-tracker route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-pregnancy-tracker.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBeGreaterThan(0);
        for (const [, method, route] of routes) {
            const url = '/api/patient/pregnancy-tracker' + (route === '/' ? '' : route);
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
    });

    test('every patient health-events route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-health-events.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBe(3);
        for (const [, method, route] of routes) {
            const url = '/api/patient/health-events' + (route === '/' ? '' : route.replace(':id', '12'));
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
    });

    test('every patient pre-anamnesa route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-pre-anamnesa.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBeGreaterThan(0);
        for (const [, method, route] of routes) {
            const url = '/api/patient/pre-anamnesa' + route.replace(':appointmentId', '12');
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
        expect(isPatientAllowedRoute('DELETE', '/api/patient/pre-anamnesa/12')).toBe(false);
        expect(isPatientAllowedRoute('GET', '/api/patient/pre-anamnesa/abc')).toBe(false);
    });

    test('every patient booking-category route is reachable by a patient token', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.join(__dirname, '../../routes/patient-booking-category.js'), 'utf8');
        const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)'/g)];
        expect(routes.length).toBeGreaterThan(0);
        for (const [, method, route] of routes) {
            const url = '/api/patient/booking-category' + route;
            expect([method.toUpperCase(), url, isPatientAllowedRoute(method.toUpperCase(), url)]).toEqual([method.toUpperCase(), url, true]);
        }
        expect(isPatientAllowedRoute('GET', '/api/patient/booking-category/status')).toBe(true);
        expect(isPatientAllowedRoute('POST', '/api/patient/booking-category/status')).toBe(false);
        expect(isPatientAllowedRoute('GET', '/api/patient/booking-category/classify')).toBe(false);
        expect(isPatientAllowedRoute('POST', '/api/patient/booking-category/other')).toBe(false);
    });
});
