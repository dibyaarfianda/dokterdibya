'use strict';

const express = require('express');
const { verifyToken, verifyStaffToken, requireDoctorRoleOnly } = require('../../middleware/auth');
const { asyncHandler } = require('../../middleware/errorHandler');
const { sundayClinicClosingSchemaGuard } = require('../../services/SundayClinicClosingSchemaValidator');
const handlers = require('../../services/sunday-clinic/closing');

const router = express.Router();

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

// Every staff member who can open Klinik Privat may read the closing recap
// (the HTTP boundary checks sunday_clinic.view). Only a doctor may close a
// day: no account permission can delegate that action.
const closingView = [noStore, verifyStaffToken, sundayClinicClosingSchemaGuard];
const closingFinalize = [noStore, verifyToken, requireDoctorRoleOnly, sundayClinicClosingSchemaGuard];

router.get('/closing/preview', ...closingView, asyncHandler(handlers.getClosingPreview));
router.post('/closing', ...closingFinalize, asyncHandler(handlers.postClosing));
router.get('/closings', ...closingView, asyncHandler(handlers.getClosings));
router.get('/closings/:id', ...closingView, asyncHandler(handlers.getClosingById));

module.exports = router;
