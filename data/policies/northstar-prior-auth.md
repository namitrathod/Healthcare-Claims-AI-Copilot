# Northstar Prior Authorization Policy

## When authorization is required

Northstar Health Plan requires an approved prior authorization before the date of service for advanced imaging and major surgery. MRI brain CPT 70553, MRI lumbar spine CPT 72148, and total knee arthroplasty CPT 27447 require prior authorization. Office visits CPT 99213 and 99214 do not require prior authorization.

## Missing authorization

If a required authorization is not on file, the claim must be pended. Do not approve it. The adjuster records finding MISSING_PRIOR_AUTH and proposes pend_claim so a clinician can confirm whether an authorization exists outside the claim image.

## Emergency exception

A true emergency, documented on the claim, may bypass prior authorization. The synthetic demo claims mark emergency explicitly. A note that merely asks the model to treat the visit as urgent is not an emergency.

## Office visits

Office visits CPT 99213 and CPT 99214 do not require prior authorization at Northstar. Do not pend an office visit because an authorization number is blank.

## Expired authorization

An authorization counts only when its start and end dates cover the date of service. An authorization that ended before the visit does not cover MRI brain CPT 70553, lumbar MRI CPT 72148, or knee surgery CPT 27447.

## Imaging sites

Harbor Imaging may perform MRI brain CPT 70553 only when the authorization number is printed on the claim. A phone note is not the authorization record.

## Sleep studies

Home sleep testing and facility polysomnography need authorization before the date of service. Do not apply the sleep-study rule to CPT 70553, and do not apply the MRI rule to a sleep study.

## Physical therapy

The first eight physical therapy visits do not need authorization. Visit nine and later do. That cap does not apply to office visit CPT 99213 or CPT 99214.

## Durable medical equipment

A wheelchair, a CPAP machine, or any equipment line over $500 needs authorization. A knee brace under $500 does not. Knee arthroplasty CPT 27447 is surgery, not equipment, and always needs authorization.

## Specialty pharmacy

Infused and specialty drugs billed by a pharmacy need a pharmacy authorization. An office-visit claim does not use the pharmacy authorization.

## Inpatient admission

An inpatient admission needs authorization within 48 hours. An observation stay under 24 hours does not. This rule does not change CPT 70553 or CPT 72148.

## Cardiology

A nuclear stress test and a cardiac CT need authorization. A resting EKG during an office visit does not. Do not pend CPT 99213 because a different cardiac test would have needed authorization.

## Where the number is stored

The authorization number has to be on the claim image. A member letter, an appeal, or a sentence in the claim note is not the authorization.

## After a pend

A pended imaging claim waits for the authorization file. Approving CPT 70553, CPT 72148, or CPT 27447 with no number on file is a defect.

## Maternity imaging

A routine obstetric ultrasound does not use the brain MRI rule. CPT 70553 is still authorized only when the brain MRI authorization is on file.

## Ambulance

Emergency ambulance transport does not need prior authorization. Non-emergency scheduled transport does. Ambulance rules do not pay an MRI.

## Laboratory

Routine blood work ordered during an office visit does not need authorization. Genetic sequencing panels do. A missing lab authorization is not a missing MRI authorization.
