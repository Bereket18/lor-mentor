/**
 * One-off backfill: give every academic year that has zero semesters its
 * programme's semesters.
 *
 * Why it exists: creating a year now provisions its semesters automatically
 * (see academic-years.service.ts), but years created before that change can be
 * left with none. This script finds exactly those years (`semesters: none`) and
 * creates "Semester 1".."Semester N", where N is the department's
 * `semesterCount` (default 2).
 *
 * Safety:
 *  - DRY RUN by default; nothing is written without `--apply`.
 *  - Never scheduled, never run automatically. It is an explicit admin action.
 *  - Only years with ZERO semesters are touched. A year that already has any
 *    semester (even a wrong number) is left alone.
 *
 * Usage:
 *   npm run backfill:year-semesters --workspace=apps/api              # dry run
 *   npm run backfill:year-semesters --workspace=apps/api -- --apply   # write
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  normalizeSemesterCount,
  semesterNamesFor,
} from '../modules/academic-years/semester-provisioning';

interface Options {
  apply: boolean;
}

function parseArgs(argv: string[]): Options {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      [
        'Backfill semesters for academic years that have none.',
        '',
        '  --dry-run   report what would be created (default)',
        '  --apply     actually create the semesters',
        '',
        'Run the dry run first and read it. This script is never automatic.',
      ].join('\n'),
    );
    process.exit(0);
  }
  return { apply: argv.includes('--apply') };
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set; refusing to run.');
    process.exit(1);
  }

  const { apply } = parseArgs(process.argv.slice(2));
  const pool = new Pool({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

  try {
    const years = await prisma.academicYear.findMany({
      where: { semesters: { none: {} } },
      orderBy: [{ departmentId: 'asc' }, { label: 'asc' }],
      include: {
        department: { select: { name: true, semesterCount: true } },
      },
    });

    console.log(
      `Backfill semesters (${apply ? 'APPLY' : 'DRY RUN'}) — ${years.length} year(s) with no semesters`,
    );

    let created = 0;
    for (const year of years) {
      const names = semesterNamesFor(
        normalizeSemesterCount(year.department.semesterCount),
      );
      const label = `${year.department.name} / ${year.label} (${year.id})`;
      if (!apply) {
        console.log(`  would create ${names.join(', ')} for ${label}`);
        continue;
      }
      const result = await prisma.semester.createMany({
        data: names.map((name) => ({ academicYearId: year.id, name })),
      });
      created += result.count;
      console.log(`  created ${names.join(', ')} for ${label}`);
    }

    console.log(
      apply
        ? `Done. Created ${created} semester(s).`
        : 'Dry run only. Re-run with --apply to create the semesters.',
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(
    'Backfill failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});
