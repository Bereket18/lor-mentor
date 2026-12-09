import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { AcademicYearsService } from './academic-years.service';
import { DEFAULT_SEMESTER_COUNT } from './semester-provisioning';

describe('AcademicYearsService.create', () => {
  const departmentFindUnique = jest.fn();
  const yearCreate = jest.fn();
  const service = new AcademicYearsService({
    department: { findUnique: departmentFindUnique },
    academicYear: { create: yearCreate },
  } as unknown as PrismaService);

  beforeEach(() => {
    departmentFindUnique.mockReset();
    yearCreate.mockReset();
    yearCreate.mockImplementation((args: unknown) => args);
  });

  it('creates the department’s semesters with the year', async () => {
    departmentFindUnique.mockResolvedValue({ id: 'dept-1', semesterCount: 3 });

    await service.create({ departmentId: 'dept-1', label: 'Year 1' });

    expect(yearCreate).toHaveBeenCalledTimes(1);
    const args = yearCreate.mock.calls[0][0] as {
      data: { semesters: { create: { name: string }[] } };
    };
    expect(args.data.semesters.create).toEqual([
      { name: 'Semester 1' },
      { name: 'Semester 2' },
      { name: 'Semester 3' },
    ]);
  });

  it('defaults to two semesters when the department has no count', async () => {
    departmentFindUnique.mockResolvedValue({ id: 'dept-1' });

    await service.create({ departmentId: 'dept-1', label: 'Year 1' });

    const args = yearCreate.mock.calls[0][0] as {
      data: { semesters: { create: { name: string }[] } };
    };
    expect(args.data.semesters.create).toHaveLength(DEFAULT_SEMESTER_COUNT);
    expect(args.data.semesters.create[0]).toEqual({ name: 'Semester 1' });
  });

  it('rejects an unknown department', async () => {
    departmentFindUnique.mockResolvedValue(null);

    await expect(
      service.create({ departmentId: 'missing', label: 'Year 1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(yearCreate).not.toHaveBeenCalled();
  });
});
