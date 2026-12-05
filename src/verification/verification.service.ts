import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { InternalServerErrorException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { VerificationStatus } from '@prisma/client';

@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  async createRequest(
    companyId: string,
    data: {
      documentUrl: string;
      documentType?: string;
      fileName?: string;
      publicId?: string;
      note?: string;
    },
  ) {
    if (!data.documentUrl) {
      throw new BadRequestException('Belge URL zorunludur');
    }

    const existing =
      await this.prisma.verificationRequest.findFirst({
        where: {
          companyId,
          status: VerificationStatus.PENDING,
        },
      });

    if (existing) {
      throw new BadRequestException(
        'Zaten bekleyen bir doğrulama başvurunuz var',
      );
    }

    return this.prisma.verificationRequest.create({
      data: {
        companyId,
        documentUrl: data.documentUrl,
        documentType: data.documentType || null,
        fileName: data.fileName || null,
        publicId: data.publicId || null,
        note: data.note || null,
      },
      include: {
        company: true,
      },
    });
  }

  async submitWithFile(
    companyId: string,
    file: Express.Multer.File,
    input: { documentType?: string; note?: string },
  ) {
    if (typeof companyId !== 'string' || !companyId.trim()) {
      throw new BadRequestException('Firma bilgisi bulunamadi');
    }

    if (!file?.buffer || !file.originalname) {
      throw new BadRequestException('Belge zorunludur');
    }

    const name = file.originalname.replace(/\\/g, '/').split('/').pop() || '';
    const extension = name.toLowerCase().split('.').pop() || '';
    const allowed: Record<string, string> = {
      pdf: 'application/pdf',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
    };

    if (
      !allowed[extension] ||
      allowed[extension] !== file.mimetype ||
      file.buffer.length === 0 ||
      file.buffer.length > 10 * 1024 * 1024
    ) {
      throw new BadRequestException('Gecersiz belge bicimi veya boyutu');
    }

    const content = file.buffer;
    const validContent =
      (extension === 'pdf' &&
        content.subarray(0, 5).toString('ascii') === '%PDF-') ||
      (['jpg', 'jpeg'].includes(extension) &&
        content.subarray(0, 3).toString('hex') === 'ffd8ff') ||
      (extension === 'png' &&
        content.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
      (extension === 'webp' &&
        content.subarray(0, 4).toString('ascii') === 'RIFF' &&
        content.subarray(8, 12).toString('ascii') === 'WEBP');

    if (!validContent) {
      throw new BadRequestException('Belge icerigi gecersiz');
    }

    const documentType = input?.documentType || 'VERGI_LEVHASI';
    const note = input?.note || '';

    if (
      typeof documentType !== 'string' ||
      !/^[A-Z0-9_]{2,64}$/.test(documentType) ||
      typeof note !== 'string' ||
      note.length > 1000
    ) {
      throw new BadRequestException('Basvuru bilgileri gecersiz');
    }

    const existing = await this.prisma.verificationRequest.findFirst({
      where: {
        companyId,
        status: VerificationStatus.PENDING,
      },
      select: { id: true },
    });

    if (existing) {
      throw new BadRequestException(
        'Zaten bekleyen bir dogrulama basvurunuz var',
      );
    }

    const resourceType = extension === 'pdf' ? 'raw' : 'image';
    const folder = 'tedarik-pazari-platform/verification-documents';
    const fileId = randomUUID() + (extension === 'pdf' ? '.pdf' : '');

    const uploaded = await this.cloudinary.uploadBuffer(content, {
      folder,
      public_id: fileId,
      resource_type: resourceType,
      type: 'authenticated',
      overwrite: false,
    });

    if (
      uploaded.type !== 'authenticated' ||
      uploaded.resource_type !== resourceType ||
      uploaded.public_id !== `${folder}/${fileId}` ||
      typeof uploaded.secure_url !== 'string'
    ) {
      throw new InternalServerErrorException(
        'Ozel belge yuklemesi dogrulanamadi',
      );
    }

    try {
      return await this.prisma.verificationRequest.create({
        data: {
          companyId,
          documentUrl: uploaded.secure_url,
          publicId: uploaded.public_id,
          documentType,
          fileName: name.slice(0, 180),
          note,
        },
        select: {
          id: true,
          companyId: true,
          documentType: true,
          fileName: true,
          note: true,
          status: true,
          createdAt: true,
        },
      });
    } catch (error) {
      // Kayit gercekte olusmussa belge kesinlikle silinmez.
      let referenced: boolean;

      try {
        const saved = await this.prisma.verificationRequest.findFirst({
          where: { publicId: uploaded.public_id },
          select: { id: true },
        });
        referenced = Boolean(saved);
      } catch {
        // Veritabani sorgusu basarisizsa silmek guvenli degildir.
        console.error(
          'Belge kaydi dogrulanamadi; manuel inceleme gerekli',
        );
        throw error;
      }

      if (!referenced) {
        try {
          await this.cloudinary.deleteOrphanVerificationDocument(
            uploaded.public_id,
            resourceType,
          );
        } catch {
          console.error(
            'Sahipsiz belge temizligi basarisiz; manuel inceleme gerekli',
          );
        }
      }

      throw error;
    }
  }

  async getOwnDocumentRecord(
    companyId: string,
    requestId: string,
  ) {
    if (!companyId?.trim() || !requestId?.trim()) {
      throw new NotFoundException('Belge bulunamadi');
    }

    const record = await this.prisma.verificationRequest.findFirst({
      where: {
        id: requestId,
        companyId,
      },
      select: {
        id: true,
        companyId: true,
        publicId: true,
        documentUrl: true,
        documentType: true,
        fileName: true,
      },
    });

    if (!record) {
      throw new NotFoundException('Belge bulunamadi');
    }

    return record;
  }

  // Yalnizca AdminGuard korumali API tarafindan cagrilacak.
  async getAdminDocumentRecord(requestId: string) {
    if (!requestId?.trim()) {
      throw new NotFoundException('Belge bulunamadi');
    }

    const record = await this.prisma.verificationRequest.findUnique({
      where: { id: requestId },
      select: {
        id: true,
        companyId: true,
        publicId: true,
        documentUrl: true,
        documentType: true,
        fileName: true,
      },
    });

    if (!record) {
      throw new NotFoundException('Belge bulunamadi');
    }

    return record;
  }

  private createDocumentAccess(record: {
    publicId: string | null;
    documentUrl: string;
  }) {
    const fail = () => {
      throw new NotFoundException(
        'Belgeye guvenli erisim saglanamadi',
      );
    };

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;

    if (!record.publicId || !cloudName || !record.documentUrl) {
      return fail();
    }

    let parsed: URL;
    try {
      parsed = new URL(record.documentUrl);
    } catch {
      return fail();
    }

    if (
      parsed.origin !== 'https://res.cloudinary.com' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return fail();
    }

    const match = /^\/([^/]+)\/(raw|image)\/authenticated\/v\d+\/(.+)$/
      .exec(parsed.pathname);

    if (!match || match[1] !== cloudName) {
      return fail();
    }

    let storedName: string;
    try {
      storedName = decodeURIComponent(match[3]);
    } catch {
      return fail();
    }

    const resourceType = match[2] as 'raw' | 'image';
    const format = storedName.split('.').pop()?.toLowerCase() || '';

    const validName =
      resourceType === 'raw'
        ? format === 'pdf' &&
          (storedName === record.publicId ||
           storedName === record.publicId + '.pdf')
        : ['jpg', 'jpeg', 'png', 'webp'].includes(format) &&
          storedName === record.publicId + '.' + format;

    if (!validName) {
      return fail();
    }

    try {
      return this.cloudinary.createVerificationDocumentDownloadUrl(
        record.publicId,
        resourceType,
        format,
      );
    } catch {
      return fail();
    }
  }

  async getOwnDocumentAccess(companyId: string, requestId: string) {
    const record = await this.getOwnDocumentRecord(companyId, requestId);
    return this.createDocumentAccess(record);
  }

  async getAdminDocumentAccess(requestId: string) {
    const record = await this.getAdminDocumentRecord(requestId);
    return this.createDocumentAccess(record);
  }

  async myRequests(companyId: string) {
    return this.prisma.verificationRequest.findMany({
      where: { companyId },
      select: {
        id: true,
        companyId: true,
        documentType: true,
        fileName: true,
        note: true,
        adminNote: true,
        status: true,
        createdAt: true,
        reviewedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }
}
