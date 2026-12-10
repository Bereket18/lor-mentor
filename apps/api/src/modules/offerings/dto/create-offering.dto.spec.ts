import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOfferingDto, MAX_BULK_ITEMS } from './create-offering.dto';

/**
 * The only route that accepts an array body field caps it at 500, so one
 * request cannot be turned into an unbounded multi-row write (design 4).
 */
describe('CreateOfferingDto bulk cap', () => {
  const build = (teacherIds: string[]) =>
    plainToInstance(CreateOfferingDto, {
      courseId: 'course-1',
      batchId: 'batch-1',
      curriculumTermId: 'term-1',
      teacherIds,
    });

  it('accepts a full page of teachers', async () => {
    const errors = await validate(
      build(Array.from({ length: MAX_BULK_ITEMS }, (_, i) => `t-${i}`)),
    );
    expect(errors).toHaveLength(0);
  });

  it('refuses one teacher over the cap', async () => {
    const errors = await validate(
      build(Array.from({ length: MAX_BULK_ITEMS + 1 }, (_, i) => `t-${i}`)),
    );
    expect(errors.some((error) => error.property === 'teacherIds')).toBe(true);
  });
});
