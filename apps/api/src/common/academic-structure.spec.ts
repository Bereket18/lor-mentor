import { ConfigService } from '@nestjs/config';
import {
  hasCapability,
  maySeeEnrollmentReason,
  serializeEnrollments,
  stripEnrollmentReason,
} from './access-control';
import { isAcademicBatchesEnabled } from './academic-batches';

/** A minimal ConfigService stand-in for the flag reader. */
function configWith(value: string | undefined): ConfigService {
  return { get: () => value } as unknown as ConfigService;
}

describe('ACADEMIC_BATCHES_ENABLED', () => {
  it('is off by default and for anything but the literal "true"', () => {
    expect(isAcademicBatchesEnabled(configWith(undefined))).toBe(false);
    expect(isAcademicBatchesEnabled(configWith('false'))).toBe(false);
    expect(isAcademicBatchesEnabled(configWith('1'))).toBe(false);
    expect(isAcademicBatchesEnabled(configWith('yes'))).toBe(false);
  });

  it('is on only for (case-insensitive) "true"', () => {
    expect(isAcademicBatchesEnabled(configWith('true'))).toBe(true);
    expect(isAcademicBatchesEnabled(configWith('TRUE'))).toBe(true);
    expect(isAcademicBatchesEnabled(configWith(' true '))).toBe(true);
  });
});

describe('capabilities (design section 10)', () => {
  it('gives the registrar academic.manage but not academic.setup', () => {
    expect(hasCapability('REGISTRAR', 'academic.manage')).toBe(true);
    expect(hasCapability('REGISTRAR', 'academic.setup')).toBe(false);
  });

  it('gives admin/super-admin both capabilities', () => {
    expect(hasCapability('ADMIN', 'academic.manage')).toBe(true);
    expect(hasCapability('ADMIN', 'academic.setup')).toBe(true);
    expect(hasCapability('SUPER_ADMIN', 'academic.setup')).toBe(true);
  });

  it('gives teachers and students neither', () => {
    expect(hasCapability('TEACHER', 'academic.manage')).toBe(false);
    expect(hasCapability('STUDENT', 'academic.manage')).toBe(false);
    expect(hasCapability('STUDENT', 'academic.setup')).toBe(false);
  });
});

describe('enrollment reason confidentiality (design section 5.1)', () => {
  const row = { id: 'e1', status: 'DROPPED', reason: 'left the programme' };

  it('is visible only to registrar/admin/super-admin', () => {
    expect(maySeeEnrollmentReason('ADMIN')).toBe(true);
    expect(maySeeEnrollmentReason('SUPER_ADMIN')).toBe(true);
    expect(maySeeEnrollmentReason('REGISTRAR')).toBe(true);
    expect(maySeeEnrollmentReason('TEACHER')).toBe(false);
    expect(maySeeEnrollmentReason('STUDENT')).toBe(false);
  });

  it('strips reason for teacher and student responses but keeps status', () => {
    const teacherView = serializeEnrollments([row], 'TEACHER');
    expect(teacherView[0]).not.toHaveProperty('reason');
    expect(teacherView[0]).toMatchObject({ id: 'e1', status: 'DROPPED' });

    const studentView = serializeEnrollments([row], 'STUDENT');
    expect(studentView[0]).not.toHaveProperty('reason');

    const adminView = serializeEnrollments([row], 'ADMIN');
    expect(adminView[0]).toHaveProperty('reason', 'left the programme');
  });

  it('stripEnrollmentReason removes only the reason', () => {
    expect(stripEnrollmentReason(row)).toEqual({ id: 'e1', status: 'DROPPED' });
  });
});
