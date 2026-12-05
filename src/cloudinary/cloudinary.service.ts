import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import {
  UploadApiOptions,
  UploadApiResponse,
  v2 as cloudinary,
} from 'cloudinary';

@Injectable()
export class CloudinaryService {
  constructor() {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
      secure: true,
    });
  }

  async deleteDisputeEvidence(
    publicId: string,
    resourceType: 'image' | 'raw',
  ): Promise<void> {
    if (
      typeof publicId !== 'string' ||
      !publicId.startsWith('tedarik-pazari-platform/disputes/') ||
      publicId.length <= 'tedarik-pazari-platform/disputes/'.length ||
      !['image', 'raw'].includes(resourceType)
    ) {
      throw new Error('Geçersiz uyuşmazlık dosyası kimliği');
    }

    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      type: 'authenticated',
      invalidate: true,
    });

    if (result.result !== 'ok' && result.result !== 'not found') {
      throw new InternalServerErrorException(
        'Uyuşmazlık dosyası Cloudinary üzerinden silinemedi',
      );
    }
  }

  createDisputeEvidenceDownloadUrl(
    publicId: string,
    resourceType: 'image' | 'raw',
    format: string,
  ): { url: string; expiresAt: string } {
    if (
      typeof publicId !== 'string' ||
      !publicId.startsWith('tedarik-pazari-platform/disputes/') ||
      publicId.length <= 'tedarik-pazari-platform/disputes/'.length ||
      !['image', 'raw'].includes(resourceType) ||
      !['pdf', 'jpg', 'jpeg', 'png', 'webp'].includes(format)
    ) {
      throw new Error('Geçersiz özel kanıt dosyası referansı');
    }

    const expiresAt = Math.floor(Date.now() / 1000) + 300;

    const url = cloudinary.utils.private_download_url(
      publicId,
      format,
      {
        resource_type: resourceType,
        type: 'authenticated',
        expires_at: expiresAt,
        attachment: true,
      },
    );

    if (!url || !url.startsWith('https://')) {
      throw new Error('Güvenli kanıt indirme bağlantısı oluşturulamadı');
    }

    return {
      url,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    };
  }

  async deleteChatUpload(
    publicId: string,
    resourceType: 'image' | 'raw',
    deliveryType: 'authenticated' | 'upload',
  ): Promise<void> {
    if (
      typeof publicId !== 'string' ||
      !/^tedarik-pazari-platform\/chat\/[A-Za-z0-9_-]+(?:\.pdf)?$/.test(publicId) ||
      !['image', 'raw'].includes(resourceType) ||
      !['authenticated', 'upload'].includes(deliveryType)
    ) {
      throw new InternalServerErrorException(
        'Gecersiz sohbet dosyasi temizleme referansi',
      );
    }

    const result = await cloudinary.uploader.destroy(
      publicId,
      {
        resource_type: resourceType,
        type: deliveryType,
        invalidate: true,
      },
    );

    if (result?.result !== 'ok' && result?.result !== 'not found') {
      throw new InternalServerErrorException(
        'Sohbet dosyasi temizlenemedi; manuel inceleme gerekli',
      );
    }
  }

  createChatDownloadUrl(
    publicId: string,
    resourceType: 'image' | 'raw',
    format: string,
  ): { url: string; expiresAt: string } {
    const validId =
      typeof publicId === 'string' &&
      /^tedarik-pazari-platform\/chat\/[A-Za-z0-9_-]+(?:\.pdf)?$/.test(publicId);

    const validFormat =
      (resourceType === 'raw' && format === 'pdf') ||
      (resourceType === 'image' &&
        ['jpg', 'jpeg', 'png', 'webp'].includes(format));

    if (
      !validId ||
      !validFormat ||
      (resourceType === 'image' && publicId.endsWith('.pdf'))
    ) {
      throw new InternalServerErrorException(
        'Gecersiz ozel sohbet dosyasi referansi',
      );
    }

    const expiresAt = Math.floor(Date.now() / 1000) + 300;

    const url = cloudinary.utils.private_download_url(
      publicId,
      format,
      {
        resource_type: resourceType,
        type: 'authenticated',
        expires_at: expiresAt,
        attachment: true,
      },
    );

    if (
      typeof url !== 'string' ||
      !url.startsWith('https://')
    ) {
      throw new InternalServerErrorException(
        'Guvenli sohbet dosyasi baglantisi olusturulamadi',
      );
    }

    return {
      url,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    };
  }

  createVerificationDocumentDownloadUrl(
    publicId: string,
    resourceType: 'image' | 'raw',
    format: string,
  ): { url: string; expiresAt: string } {
    const prefix = 'tedarik-pazari-platform/verification-documents/';

    const validId =
      typeof publicId === 'string' &&
      publicId.startsWith(prefix) &&
      /^[A-Za-z0-9_-]+(?:\.pdf)?$/.test(
        publicId.slice(prefix.length),
      );

    const validFormat =
      (resourceType === 'raw' && format === 'pdf') ||
      (resourceType === 'image' &&
        ['jpg', 'jpeg', 'png', 'webp'].includes(format));

    if (!validId || !validFormat) {
      throw new Error('Gecersiz firma dogrulama belgesi referansi');
    }

    const expiresAt = Math.floor(Date.now() / 1000) + 300;

    const url = cloudinary.utils.private_download_url(
      publicId,
      format,
      {
        resource_type: resourceType,
        type: 'authenticated',
        expires_at: expiresAt,
        attachment: true,
      },
    );

    if (typeof url !== 'string' || !url.startsWith('https://')) {
      throw new Error('Guvenli belge baglantisi olusturulamadi');
    }

    return {
      url,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    };
  }

  async deleteOrphanVerificationDocument(
    publicId: string,
    resourceType: 'image' | 'raw',
  ): Promise<void> {
    const prefix = 'tedarik-pazari-platform/verification-documents/';

    const uuid =
      '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-' +
      '[89ab][0-9a-f]{3}-[0-9a-f]{12}';

    const expected = new RegExp(
      '^' + uuid + (resourceType === 'raw' ? '\\.pdf' : '') + '$',
    );

    if (
      typeof publicId !== 'string' ||
      !publicId.startsWith(prefix) ||
      !['raw', 'image'].includes(resourceType) ||
      !expected.test(publicId.slice(prefix.length))
    ) {
      throw new Error('Gecersiz firma belgesi temizleme referansi');
    }

    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      type: 'authenticated',
      invalidate: true,
    });

    if (result?.result !== 'ok' && result?.result !== 'not found') {
      throw new InternalServerErrorException(
        'Sahipsiz firma belgesi temizlenemedi',
      );
    }
  }

  uploadBuffer(
    buffer: Buffer,
    options: UploadApiOptions = {},
  ): Promise<UploadApiResponse> {
    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        options,
        (error, result) => {
          if (error || !result) {
            reject(
              new InternalServerErrorException(
                error?.message ||
                  'Cloudinary yükleme işlemi başarısız oldu',
              ),
            );
            return;
          }

          resolve(result);
        },
      );

      uploadStream.end(buffer);
    });
  }
}
