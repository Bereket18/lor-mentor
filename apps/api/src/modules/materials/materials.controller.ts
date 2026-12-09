import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Res,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import type { Response } from 'express';
import type { Request } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { MaterialsService } from './materials.service';
import { CreateMaterialDto } from './dto/create-material.dto';
import { UpdateMaterialDto } from './dto/update-material.dto';

import type { RequestUser } from '../../common/types/request-user';

const uploadDir = path.join(process.cwd(), 'uploads', 'materials');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Multer storage configuration — where and how uploaded files are saved
const storage = diskStorage({
  destination: uploadDir,
  filename: (req, file, callback) => {
    // Generate a random filename — NEVER trust the original filename
    // (it could contain malicious characters or be used to guess
    // other files). Keep only the original extension.
    const randomName = crypto.randomBytes(16).toString('hex');
    const ext = path.extname(file.originalname);
    callback(null, `${randomName}${ext}`);
  },
});

// Only allow specific file types — reject everything else immediately
function fileFilter(
  _req: Request,
  file: Express.Multer.File,
  callback: (error: Error | null, acceptFile: boolean) => void,
) {
  const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
  if (!allowed.includes(file.mimetype)) {
    return callback(
      new BadRequestException('Only PDF, JPEG, PNG, or WEBP files are allowed'),
      false,
    );
  }
  callback(null, true);
}

@Controller('materials')
export class MaterialsController {
  constructor(private readonly service: MaterialsService) {}

  // GET /api/v1/materials?courseId=xxx
  @Get()
  @UseGuards(JwtAuthGuard)
  findByCourse(
    @Query('courseId') courseId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.findByCourse(courseId, user.id);
  }

  @Get(':id/ai-status')
  @UseGuards(JwtAuthGuard, SubscriptionGuard)
  getAiStatus(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.getAiStatusForMaterial(id, user.id);
  }

  // Re-run AI generation for a PDF whose job failed (teacher/admin only, and
  // only for a course the caller manages).
  @Post(':id/ai-regenerate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPER_ADMIN', 'TEACHER')
  regenerateAi(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.regenerateAiForMaterial(id, user.id, user.role);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  findOne(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.findOne(id, user.id);
  }

  // ── THE SECURE FILE SERVING ENDPOINT ────────────────────────────
  // GET /api/v1/materials/:id/file
  // This is the ONLY way to actually retrieve file bytes
  @Get(':id/file')
  @UseGuards(JwtAuthGuard)
  async getFile(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ) {
    const { fullPath, mimeType } = await this.service.getFilePathForStudent(
      id,
      user.id,
    );

    // Stream the file directly — never load the whole thing into memory
    res.setHeader('Content-Type', mimeType);
    // 'inline' = browser displays it; 'attachment' would force a download.
    // We use inline + we never include a download-friendly filename,
    // making casual downloading slightly harder (full prevention
    // requires more advanced PDF.js viewer restrictions — future sprint)
    res.setHeader('Content-Disposition', 'inline');
    res.sendFile(fullPath);
  }

  // POST /api/v1/materials/upload — PDF or IMAGE
  @Post('upload')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPER_ADMIN', 'TEACHER')
  @UseInterceptors(
    FileInterceptor('file', {
      storage,
      fileFilter,
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  uploadFile(
    @Body() dto: CreateMaterialDto,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.createWithFile(dto, file, user.id, user.role);
  }

  // POST /api/v1/materials/youtube
  @Post('youtube')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPER_ADMIN', 'TEACHER')
  createYoutube(
    @Body() dto: CreateMaterialDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.createYoutube(dto, user.id, user.role);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPER_ADMIN', 'TEACHER')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateMaterialDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.update(id, dto, user.id, user.role);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPER_ADMIN', 'TEACHER')
  remove(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.remove(id, user.id, user.role);
  }
}
