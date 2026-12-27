const PAYROLL_CONFIG = Object.freeze({
    BASE_AMOUNT: 150000,
    ADDITIONAL_RATE: 100000
});

const DRIVER_PAYROLL_CONFIG = Object.freeze({
    FIXED_SALARY: 1000000,
    DEFAULT_DOCTOR_BONUS: 500000,
    MAX_DOCTOR_BONUS: 10000000,
    DEDUCTION_ROUNDING: 1000,
    WEEKLY_DAY_OFF: 0
});

function toInteger(value, fieldName) {
    const normalized = value === undefined || value === null || value === '' ? 0 : Number(value);
    if (!Number.isInteger(normalized)) {
        throw new Error(`${fieldName} harus berupa bilangan bulat`);
    }
    return normalized;
}

const MAX_PAYROLL_RATE = 10000000;

function normalizeRateValue(value, fallback, fieldName) {
    if (value === undefined || value === null || value === '') return fallback;
    const rate = toInteger(value, fieldName);
    if (rate < 0) {
        throw new Error(`${fieldName} tidak boleh negatif`);
    }
    if (rate > MAX_PAYROLL_RATE) {
        throw new Error(`${fieldName} maksimal ${MAX_PAYROLL_RATE}`);
    }
    return rate;
}

// Rates are snapshotted per batch; missing values (legacy batches) fall back
// to the original 150rb / 100rb defaults so historical totals never change.
function normalizePayrollRates(rates = {}) {
    const source = rates || {};
    return {
        base_amount: normalizeRateValue(
            source.base_amount !== undefined ? source.base_amount : source.base_rate,
            PAYROLL_CONFIG.BASE_AMOUNT,
            'tarif_hadir_pertama'
        ),
        additional_rate: normalizeRateValue(source.additional_rate, PAYROLL_CONFIG.ADDITIONAL_RATE, 'tarif_hadir_tambahan')
    };
}

function normalizeAllowanceAmount(value) {
    return normalizeRateValue(value, 0, 'tunjangan');
}

/**
 * total = hadir pertama + hadir tambahan x tarif + tunjangan + penyesuaian.
 * Tunjangan tugas (mis. stok obat, HR) hanya dibayar jika hadir >= 1, kecuali
 * allowance_always (manager): tetap dibayar walaupun tidak ada jaga.
 */
function calculatePayroll(attendanceCount, adjustmentAmount = 0, options = {}) {
    const count = toInteger(attendanceCount, 'jumlah_hadir');
    const adjustment = toInteger(adjustmentAmount, 'bonus_penyesuaian');
    const rates = normalizePayrollRates(options);
    const allowance = normalizeAllowanceAmount(options && options.allowance_amount);

    if (count < 0) {
        throw new Error('jumlah_hadir tidak boleh negatif');
    }

    if (count === 0) {
        if (adjustment !== 0) {
            throw new Error('bonus_penyesuaian harus 0 jika jumlah_hadir 0');
        }
        const paidAllowance = options && options.allowance_always ? allowance : 0;
        return {
            attendance_count: 0,
            base_amount: 0,
            additional_count: 0,
            additional_amount: 0,
            allowance_amount: paidAllowance,
            adjustment_amount: adjustment,
            total_amount: paidAllowance + adjustment
        };
    }

    const additionalCount = Math.max(0, count - 1);
    const baseAmount = rates.base_amount;
    const additionalAmount = additionalCount * rates.additional_rate;
    const totalAmount = baseAmount + additionalAmount + allowance + adjustment;

    if (totalAmount < 0) {
        throw new Error('Pendapatan akhir tidak boleh negatif');
    }

    return {
        attendance_count: count,
        base_amount: baseAmount,
        additional_count: additionalCount,
        additional_amount: additionalAmount,
        allowance_amount: allowance,
        adjustment_amount: adjustment,
        total_amount: totalAmount
    };
}

function normalizePayrollMonth(value) {
    const month = String(value || '').trim();
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match) {
        throw new Error('bulan_gaji harus format YYYY-MM');
    }

    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    if (year < 2000 || year > 2100 || monthNumber < 1 || monthNumber > 12) {
        throw new Error('bulan_gaji tidak valid');
    }

    return month;
}

function normalizeDoctorBonus(value) {
    if (value === undefined || value === null || value === '') {
        return DRIVER_PAYROLL_CONFIG.DEFAULT_DOCTOR_BONUS;
    }
    const bonus = toInteger(value, 'tambahan_dokter');
    if (bonus < 0) {
        throw new Error('tambahan_dokter tidak boleh negatif');
    }
    if (bonus > DRIVER_PAYROLL_CONFIG.MAX_DOCTOR_BONUS) {
        throw new Error(`tambahan_dokter maksimal ${DRIVER_PAYROLL_CONFIG.MAX_DOCTOR_BONUS}`);
    }
    return bonus;
}

function calculateDriverPayroll(payrollMonth, absenceDays = 0, doctorBonus) {
    const normalizedMonth = normalizePayrollMonth(payrollMonth);
    const absence = toInteger(absenceDays, 'hari_tidak_masuk');
    if (absence < 0) {
        throw new Error('hari_tidak_masuk tidak boleh negatif');
    }
    const bonus = normalizeDoctorBonus(doctorBonus);
    const fixedSalary = DRIVER_PAYROLL_CONFIG.FIXED_SALARY;
    const monthlySalary = fixedSalary + bonus;

    const [year, monthNumber] = normalizedMonth.split('-').map(Number);
    const calendarDays = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    let sundayCount = 0;
    for (let day = 1; day <= calendarDays; day += 1) {
        if (new Date(Date.UTC(year, monthNumber - 1, day)).getUTCDay() === DRIVER_PAYROLL_CONFIG.WEEKLY_DAY_OFF) {
            sundayCount += 1;
        }
    }

    const workingDays = calendarDays - sundayCount;
    if (absence > workingDays) {
        throw new Error(`hari_tidak_masuk tidak boleh melebihi ${workingDays} hari kerja`);
    }

    const dailyDeduction = Math.ceil(
        (monthlySalary / workingDays) / DRIVER_PAYROLL_CONFIG.DEDUCTION_ROUNDING
    ) * DRIVER_PAYROLL_CONFIG.DEDUCTION_ROUNDING;
    const deductionAmount = Math.min(monthlySalary, absence * dailyDeduction);
    const totalAmount = monthlySalary - deductionAmount;

    return {
        payroll_month: `${normalizedMonth}-01`,
        calendar_days: calendarDays,
        sunday_count: sundayCount,
        working_days: workingDays,
        fixed_salary: fixedSalary,
        doctor_bonus: bonus,
        monthly_salary: monthlySalary,
        absence_days: absence,
        daily_deduction: dailyDeduction,
        deduction_amount: deductionAmount,
        total_amount: totalAmount,
        doctor_paid_amount: calculateDoctorPaidAmount(totalAmount, fixedSalary)
    };
}

// RSIA Melinda pays the fixed part in full; absence deductions come out of
// the dokterdibya part first, so the clinic's share never goes below zero.
function calculateDoctorPaidAmount(totalAmount, fixedSalary = DRIVER_PAYROLL_CONFIG.FIXED_SALARY) {
    return Math.max(0, (Number(totalAmount) || 0) - (Number(fixedSalary) || 0));
}

function validateEmployeePayrollInput(input) {
    const name = String(input && input.name ? input.name : '').trim();
    if (!name) {
        throw new Error('nama wajib diisi');
    }
    return calculatePayroll(input.attendance_count, input.adjustment_amount || 0);
}

function sumPayrollItems(items) {
    return (items || []).reduce((sum, item) => sum + (Number(item.total_amount) || 0), 0);
}

module.exports = {
    PAYROLL_CONFIG,
    DRIVER_PAYROLL_CONFIG,
    calculatePayroll,
    calculateDriverPayroll,
    calculateDoctorPaidAmount,
    normalizeDoctorBonus,
    normalizePayrollRates,
    normalizeAllowanceAmount,
    normalizePayrollMonth,
    validateEmployeePayrollInput,
    sumPayrollItems
};
