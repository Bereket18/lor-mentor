import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ReviewDto } from './dto/review.dto';
import {
  COURSE_AUDIENCE_SELECT,
  canOpenCourseById,
  canOpenMaterial,
  loadCourseVisibilityActor,
  materialWhereForActor,
} from '../courses/course-visibility';

@Injectable()
export class FlashcardsService {
  constructor(private readonly prisma: PrismaService) {}

  // All AI-generated flashcard sets for a course's materials, annotated with
  // how many cards this user has already marked "known". A course the caller
  // may not open is 404 (never an empty list), and a student is limited to
  // sets whose source material is published — the same rule the material list
  // and the file guard use.
  async getSetsForCourse(courseId: string, userId: string) {
    const actor = await loadCourseVisibilityActor(this.prisma, userId);
    if (!actor) throw new NotFoundException('Course not found');
    if (!(await canOpenCourseById(this.prisma, actor, courseId))) {
      throw new NotFoundException('Course not found');
    }

    const sets = await this.prisma.flashcardSet.findMany({
      where: {
        aiContent: {
          material: { courseId, ...materialWhereForActor(actor) },
        },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        _count: { select: { cards: true } },
        aiContent: {
          select: { material: { select: { id: true, title: true } } },
        },
      },
    });

    if (sets.length === 0) return [];

    const setIds = sets.map((s) => s.id);
    const known = await this.prisma.flashcardReview.findMany({
      where: { userId, flashcardSetId: { in: setIds }, isKnown: true },
      select: { flashcardSetId: true },
    });
    const knownBySet = known.reduce<Record<string, number>>((acc, r) => {
      acc[r.flashcardSetId] = (acc[r.flashcardSetId] ?? 0) + 1;
      return acc;
    }, {});

    return sets.map((s) => ({
      id: s.id,
      title: s.title,
      materialTitle: s.aiContent.material.title,
      totalCards: s._count.cards,
      knownCount: knownBySet[s.id] ?? 0,
    }));
  }

  // A single set with its cards and this user's known/unknown state per card.
  // The set is reachable only when its source material is openable by the
  // caller, so an unpublished or foreign material's cards cannot be read.
  async getSet(setId: string, userId: string) {
    const set = await this.prisma.flashcardSet.findUnique({
      where: { id: setId },
      select: {
        id: true,
        title: true,
        cards: {
          orderBy: { sortOrder: 'asc' },
          select: { id: true, front: true, back: true },
        },
      },
    });
    if (!set) throw new NotFoundException('Flashcard set not found');

    await this.assertSetVisible(setId, userId);

    const reviews = await this.prisma.flashcardReview.findMany({
      where: { userId, flashcardSetId: setId },
      select: { cardId: true, isKnown: true },
    });
    const knownMap = new Map(reviews.map((r) => [r.cardId, r.isKnown]));

    return {
      id: set.id,
      title: set.title,
      cards: set.cards.map((c) => ({
        ...c,
        isKnown: knownMap.get(c.id) ?? null,
      })),
    };
  }

  /**
   * Throws `NotFoundException` unless the set's source material is openable by
   * the caller. Shared by `getSet` and `review` so reading and reviewing a
   * card obey the same rule.
   */
  private async assertSetVisible(setId: string, userId: string) {
    const set = await this.prisma.flashcardSet.findUnique({
      where: { id: setId },
      select: {
        aiContent: {
          select: {
            material: {
              select: {
                isPublished: true,
                course: { select: COURSE_AUDIENCE_SELECT },
              },
            },
          },
        },
      },
    });
    if (!set) throw new NotFoundException('Flashcard set not found');

    const actor = await loadCourseVisibilityActor(this.prisma, userId);
    if (
      !actor ||
      !canOpenMaterial(actor, set.aiContent.material.course, set.aiContent.material)
    ) {
      throw new NotFoundException('Flashcard set not found');
    }
  }

  // Record (or update) whether the user knows a card. One review per
  // (user, card) thanks to the @@unique constraint — so we upsert.
  async review(setId: string, userId: string, dto: ReviewDto) {
    await this.assertSetVisible(setId, userId);

    const card = await this.prisma.flashcard.findFirst({
      where: { id: dto.cardId, flashcardSetId: setId },
      select: { id: true },
    });
    if (!card) throw new NotFoundException('Card not found in this set');

    await this.prisma.flashcardReview.upsert({
      where: { userId_cardId: { userId, cardId: dto.cardId } },
      create: {
        userId,
        cardId: dto.cardId,
        flashcardSetId: setId,
        isKnown: dto.isKnown,
      },
      update: { isKnown: dto.isKnown },
    });

    return { message: 'Saved' };
  }
}
