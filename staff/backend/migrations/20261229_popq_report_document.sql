-- POP-Q report (PDF) published next to the resume medis: new document type at the end of the list.
-- Additive and re-runnable; existing rows keep their type.

ALTER TABLE patient_documents MODIFY COLUMN document_type
    ENUM('resume_medis','usg_2d','usg_4d','usg_photo','lab_result','lab_interpretation','prescription','referral',
         'certificate','patient_usg','patient_lab','patient_other','other','popq_report') NOT NULL;
