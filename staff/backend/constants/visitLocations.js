'use strict';

/** Display config of each visit location, shared by the staff visit list and the patient portal visit history. */
const VISIT_LOCATION_CONFIG = Object.freeze({
    klinik_private: Object.freeze({
        name: 'Klinik Privat dr. Dibya',
        shortName: 'Klinik Privat',
        logo: '/images/dibyablacklogo.svg',
        color: '#3c8dbc'
    }),
    rsia_melinda: Object.freeze({
        name: 'RSIA Melinda',
        shortName: 'RSIA Melinda',
        logo: '/images/melinda-logo.png',
        color: '#e91e63'
    }),
    rsud_gambiran: Object.freeze({
        name: 'RSUD Gambiran',
        shortName: 'RSUD Gambiran',
        logo: '/images/gambiran-logo.png',
        color: '#17a2b8'
    }),
    rs_bhayangkara: Object.freeze({
        name: 'RS Bhayangkara',
        shortName: 'RS Bhayangkara',
        logo: '/images/bhayangkara-logo.png',
        color: '#28a745'
    })
});

const DEFAULT_VISIT_LOCATION = 'klinik_private';

function locationDisplay(visitLocation) {
    return VISIT_LOCATION_CONFIG[visitLocation] || VISIT_LOCATION_CONFIG[DEFAULT_VISIT_LOCATION];
}

module.exports = { VISIT_LOCATION_CONFIG, DEFAULT_VISIT_LOCATION, locationDisplay };
