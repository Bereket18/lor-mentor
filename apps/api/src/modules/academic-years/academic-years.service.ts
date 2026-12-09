import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateAcademicYearDto } from './dto/create-academic-year.dto';
import { UpdateAcademicYearDto } from './dto/update-academic-year.dto';
import {
  normalizeSemesterCount,
  semesterNamesFor,
} from './semester-provisioning';

@Injectable()
export class AcademicYearsService {
  constructor(private readonly prisma: PrismaService) {}

  // List all years for one department — used in registration dropdown
  // and admin management screen
  async findByDepartment(departmentId: string) {
    return this.prisma.academicYear.findMany({
      where: { departmentId, isArchived: false },
      orderBy: { label: 'asc' },
      include: {
        _count: { select: { semesters: true } },
      },
    });
  }

  async findOne(id: string) {
    const year = await this.prisma.academicYear.findUnique({
      where: { id },
      include: {
        department: { select: { id: true, name: true } },
        semesters: {
          where: { isArchived: false },
          orderBy: { name: 'asc' },
        },
      },
    });

    if (!year) throw new NotFoundException('Academic year not found');
    return year;
  }

  // ADMIN: create a year under a department.
  // We verify the department exists first — prevents orphaned years.
  // A year is created together with the programme's semesters (default 2) so a
  // new year is immediately usable and cannot be left with zero semesters.
  async create(dto: CreateAcademicYearDto) {
    const department = await this.prisma.department.findUnique({
      where: { id: dto.departmentId },
    });

    if (!department) {
      throw new NotFoundException('Department not found');
    }

    const semesterNames = semesterNamesFor(
      normalizeSemesterCount(department.semesterCount),
    );

    return this.prisma.academicYear.create({
      data: {
        departmentId: dto.departmentId,
        label: dto.label,
        semesters: {
          create: semesterNames.map((name) => ({ name })),
        },
      },
      include: {
        semesters: { where: { isArchived: false }, orderBy: { name: 'asc' } },
      },
    });
  }

  async update(id: string, dto: UpdateAcademicYearDto) {
    await this.ensureExists(id);
    return this.prisma.academicYear.update({ where: { id }, data: dto });
  }

  async archive(id: string) {
    await this.ensureExists(id);
    return this.prisma.academicYear.update({
      where: { id },
      data: { isArchived: true },
    });
  }

  private async ensureExists(id: string) {
    const year = await this.prisma.academicYear.findUnique({ where: { id } });
    if (!year) throw new NotFoundException('Academic year not found');
  }
}
