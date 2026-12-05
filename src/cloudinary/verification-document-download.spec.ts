import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService } from './cloudinary.service';

jest.mock('cloudinary', () => ({
  v2: {
    config: jest.fn(),
    utils: {
      private_download_url: jest.fn(),
    },
  },
}));

describe('Verification document signed download', () => {
  const signer = cloudinary.utils.private_download_url as jest.Mock;
  let service: CloudinaryService;

  beforeEach(() => {
    jest.clearAllMocks();
    signer.mockReturnValue('https://example.com/signed-document');
    service = new CloudinaryService();
  });

  it('creates a five-minute authenticated PDF link', () => {
    const start = Math.floor(Date.now() / 1000);

    const result = service.createVerificationDocumentDownloadUrl(
      'tedarik-pazari-platform/verification-documents/document_1',
      'raw',
      'pdf',
    );

    const end = Math.floor(Date.now() / 1000);

    expect(signer).toHaveBeenCalledTimes(1);
    expect(signer.mock.calls[0][2]).toEqual(
      expect.objectContaining({
        resource_type: 'raw',
        type: 'authenticated',
        attachment: true,
      }),
    );

    const expiry = signer.mock.calls[0][2].expires_at;
    expect(expiry).toBeGreaterThanOrEqual(start + 300);
    expect(expiry).toBeLessThanOrEqual(end + 300);
    expect(result.url).toBe('https://example.com/signed-document');
  });

  it.each([
    ['other-folder/document', 'raw', 'pdf'],
    ['tedarik-pazari-platform/invoices/document', 'raw', 'pdf'],
    ['tedarik-pazari-platform/verification-documents/../secret', 'raw', 'pdf'],
    ['tedarik-pazari-platform/verification-documents/', 'raw', 'pdf'],
    ['tedarik-pazari-platform/verification-documents/document', 'raw', 'exe'],
    ['tedarik-pazari-platform/verification-documents/document', 'image', 'pdf'],
  ] as const)('rejects invalid reference: %s', (id, type, format) => {
    expect(() =>
      service.createVerificationDocumentDownloadUrl(id, type, format),
    ).toThrow();

    expect(signer).not.toHaveBeenCalled();
  });

  it('rejects a non-HTTPS signer result', () => {
    signer.mockReturnValue('http://example.com/document');

    expect(() =>
      service.createVerificationDocumentDownloadUrl(
        'tedarik-pazari-platform/verification-documents/document',
        'raw',
        'pdf',
      ),
    ).toThrow();
  });
});
