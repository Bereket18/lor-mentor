import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { academicBatchesEnabledInEnv } from '../../common/academic-batches';

/**
 * Course / material visibility — THE single rule.
 *
 * This file is the only place the "who may see what" rule is written down. The
 * course list, the course detail endpoint, the material list and the
 * file-download guard all call in here, so a course that is listed is always
 * openable and a course that is openable is always listable. Do not re-express
 * this rule anywhere else.
 *
 * TODAY's rule (this hotfix deliberately does NOT depend on the college
 * lifecycle / enrolment-batch design):
 *
 *   - ADMIN / SUPER_ADMIN: every course, drafts and archived included.
 *   - TEACHER: the courses assigned to them (`teacherId === actor.id`), drafts
 *     included, so a teacher can build a course before publishing it.
 *   - STUDENT: only PUBLISHED, non-archived courses that sit in BOTH the
 *     student's department AND their academic year:
 *         course.semester.academicYearId            === actor.academicYearId
 *         course.semester.academicYear.departmentId === actor.departmentId
 *     A student therefore never sees another year, even inside the same
 *     department, and never sees another department. A student with no
 *     department or no year is shown nothing.
 *   - GUEST / unauthenticated: the public sample — published, non-archived
 *     courses. Public LISTING stays open (marketing / sample pages); opening a
 *     single course or material always requires authentication.
 *
 * Material-level unpublished state: a material carries its own `isPublished`
 * flag. A STUDENT never sees or opens an unpublished material even inside a
 * course they may open; TEACHER (owner) and ADMIN still see it so it can be
 * finished. Everywhere a material is listed for a student it is filtered the
 * same way the download guard filters it.
 */

/** The acting user's visibility-relevant fields. */
export interface CourseVisibilityActor {
  id: string;
  role: string;
  departmentId: string | null;
  academicYearId: string | null;
}

/** The course fields the rule reads. */
export interface CourseVisibilityShape {
  teacherId: string | null;
  isPublished: boolean;
  isArchived: boolean;
  semester: {
    academicYearId: string;
    academicYear: { departmentId: string };
  };
}

/** The material field the rule reads. */
export interface MaterialVisibilityShape {
  isPublished: boolean;
}

export const COURSE_VISIBILITY_ACTOR_SELECT = {
  id: true,
  role: true,
  departmentId: true,
  academicYearId: true,
} as const satisfies Prisma.UserSelect;

/** The course `select` that produces a {@link CourseVisibilityShape}. */
export const COURSE_AUDIENCE_SELECT = {
  teacherId: true,
  isPublished: true,
  isArchived: true,
  semester: {
    select: {
      academicYearId: true,
      academicYear: { select: { departmentId: true } },
    },
  },
} as const satisfies Prisma.CourseSelect;

/** Public sample: what a guest may list. */
export const PUBLIC_COURSE_WHERE = {
  isPublished: true,
  isArchived: false,
} as const satisfies Prisma.CourseWhereInput;

/**
 * The ONLY fields the public list `GET /courses?semesterId` may return, for a
 * guest and for a signed-in caller alike. It is a catalogue: the course id the
 * link needs plus display text. Deliberately absent are the `teacher` object
 * (and its email), `_count.materials`, the internal `semesterId` / `teacherId`
 * foreign keys, the archive/publish flags and the audit timestamps — none are
 * needed to render a public course link, and each is either an internal id or
 * staff-only information. Changing this list is a public-contract change.
 */
export const PUBLIC_COURSE_SELECT = {
  id: true,
  title: true,
  description: true,
  coverImage: true,
} as const satisfies Prisma.CourseSelect;

/** A where-fragment that matches no rows, for "this actor may see nothing". */
const MATCHES_NOTHING: Prisma.CourseWhereInput = { id: { in: [] } };

export function isAdminRole(role: string): boolean {
  return role === 'ADMIN' || role === 'SUPER_ADMIN';
}

/** Loads the fields `courseWhereForActor` / `canOpenCourse` need. */
export async function loadCourseVisibilityActor(
  prisma: PrismaService,
  userId: string,
): Promise<CourseVisibilityActor | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: COURSE_VISIBILITY_ACTOR_SELECT,
  });
  if (!user) return null;

  // With batches enabled the enrollment ledger is the source of truth. A
  // student's placement is read from their CURRENT row (batch department +
  // term's academic year) rather than the derived User columns, so an advance
  // takes effect the moment it commits. The User columns are kept in sync in
  // the same transaction by the ledger, so this is consistent either way.
  if (user.role !== 'STUDENT' || !academicBatchesEnabledInEnv()) {
    return user;
  }
  const current = await prisma.enrollment.findFirst({
    where: { studentId: userId, validTo: null },
    select: {
      batch: { select: { departmentId: true } },
      term: { select: { semester: { select: { academicYearId: true } } } },
    },
  });
  if (!current) return user;
  return {
    ...user,
    departmentId: current.batch.departmentId,
    academicYearId: current.term.semester.academicYearId,
  };
}

/**
 * The courses an actor may list. Combines with a base filter (e.g.
 * `{ semesterId }`) at the call site.
 */
export function courseWhereForActor(
  actor: CourseVisibilityActor,
): Prisma.CourseWhereInput {
  if (isAdminRole(actor.role)) return {};
  if (actor.role === 'TEACHER') {
    // Their own courses, drafts included so they can build them, but not
    // archived ones (those are removed from view, like /courses/mine).
    return { teacherId: actor.id, isArchived: false };
  }
  if (actor.role === 'STUDENT') {
    if (!actor.departmentId || !actor.academicYearId) {
      return MATCHES_NOTHING;
    }
    return {
      ...PUBLIC_COURSE_WHERE,
      semester: {
        academicYearId: actor.academicYearId,
        academicYear: { departmentId: actor.departmentId },
      },
    };
  }
  return PUBLIC_COURSE_WHERE;
}

/**
 * May this actor open this one course?
 *
 * `course` must have been loaded with `isPublished`, `isArchived`,
 * `teacherId` and `semester.academicYearId` + `semester.academicYear.departmentId`.
 */
export function canOpenCourse(
  actor: CourseVisibilityActor,
  course: CourseVisibilityShape,
): boolean {
  if (isAdminRole(actor.role)) return true;
  if (actor.role === 'TEACHER') {
    return course.teacherId === actor.id && !course.isArchived;
  }
  if (actor.role === 'STUDENT') {
    return (
      course.isPublished &&
      !course.isArchived &&
      !!actor.departmentId &&
      !!actor.academicYearId &&
      course.semester.academicYearId === actor.academicYearId &&
      course.semester.academicYear.departmentId === actor.departmentId
    );
  }
  // GUEST / unknown: a single course is never openable without a real role.
  return false;
}

/**
 * May this actor open this material? Course visibility first, then the
 * material's own published state for students.
 */
export function canOpenMaterial(
  actor: CourseVisibilityActor,
  course: CourseVisibilityShape,
  material: MaterialVisibilityShape,
): boolean {
  if (!canOpenCourse(actor, course)) return false;
  if (actor.role === 'STUDENT') return material.isPublished;
  return true;
}

/**
 * The materials an actor may list in a course. Used as a nested `where` on
 * `material.findMany` / a course's `materials` include so the list and the
 * download guard cannot drift.
 */
export function materialWhereForActor(
  actor: CourseVisibilityActor,
): Prisma.MaterialWhereInput {
  if (actor.role === 'STUDENT') return { isPublished: true };
  return {};
}

/**
 * Loads a material together with the course audience fields and returns its id
 * and course id only when the actor may open it — course visibility first, then
 * the material's own published state for a student (the same `canOpenMaterial`
 * rule the list, the detail and the file guard use).
 *
 * AI content (the AI status/summary, flashcards and quiz banks) is always
 * attached to a material. Every AI-content endpoint resolves the caller's reach
 * through this one helper, so an unpublished material's AI content is never
 * reachable by a student and a material in a course the caller cannot open is
 * treated as missing (the caller throws `NotFoundException`). Returns `null`
 * when the material does not exist or is not openable.
 */
export async function loadOpenableMaterial(
  prisma: PrismaService,
  actor: CourseVisibilityActor,
  materialId: string,
): Promise<{ id: string; courseId: string } | null> {
  const material = await prisma.material.findUnique({
    where: { id: materialId },
    select: {
      id: true,
      courseId: true,
      isPublished: true,
      course: { select: COURSE_AUDIENCE_SELECT },
    },
  });
  if (!material) return null;
  if (!canOpenMaterial(actor, material.course, material)) return null;
  return { id: material.id, courseId: material.courseId };
}

/**
 * The courses an actor may open, for a courseId-keyed AI endpoint (flashcards
 * / quiz list). Returns true when the actor may open the course; the caller
 * throws `NotFoundException` otherwise, mirroring `GET /materials?courseId`.
 */
export async function canOpenCourseById(
  prisma: PrismaService,
  actor: CourseVisibilityActor,
  courseId: string,
): Promise<boolean> {
  const course = await prisma.course.findFirst({
    where: { id: courseId, ...courseWhereForActor(actor) },
    select: { id: true },
  });
  return course !== null;
}
