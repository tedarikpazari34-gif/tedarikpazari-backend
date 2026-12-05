import {
  Body,
  GoneException,
  UploadedFile,
  UseInterceptors,
  Controller,
  Get,
  Post,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { VerificationService } from './verification.service';

@ApiTags('Verification')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('verification')
export class VerificationController {
  constructor(
    private readonly verificationService: VerificationService,
  ) {}

  @Post()
  legacyCreateRequest() {
    throw new GoneException(
      'Eski belge basvurusu kapatildi. Guvenli dosya yukleme yolunu kullanin.',
    );
  }

  @Post('submit-with-file')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        documentType: { type: 'string' },
        note: { type: 'string' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  submitWithFile(
    @Req() req: any,
    @UploadedFile() file: Express.Multer.File,
    @Body() input: { documentType?: string; note?: string },
  ) {
    return this.verificationService.submitWithFile(
      req.user.companyId,
      file,
      input,
    );
  }

  @Get('mine/:id/document-access')
  ownDocumentAccess(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    return this.verificationService.getOwnDocumentAccess(
      req.user.companyId,
      id,
    );
  }

  @Get('mine')
  @ApiOperation({
    summary: 'List own company verification requests',
  })
  myRequests(@Req() req: any) {
    return this.verificationService.myRequests(
      req.user.companyId,
    );
  }
}
