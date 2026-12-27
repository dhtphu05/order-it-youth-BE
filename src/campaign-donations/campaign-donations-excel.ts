import writeExcelFile, {
  type Row,
} from 'write-excel-file/universal-single-thread';
import type { DonationExportRow } from './campaign-donations.service';

export const donationExcelContentType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const confirmationTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'short',
});

const columns = [
  ['STT', 8],
  ['Họ và tên', 30],
  ['MSSV', 18],
  ['Lớp', 16],
  ['Email sinh viên', 36],
  ['Số tiền (đ)', 18],
  ['Điểm PVCĐ quy đổi', 23],
  ['Trạng thái', 20],
  ['Ngày chuyển', 18],
  ['Xác nhận lúc (giờ VN)', 25],
  ['Mã ủng hộ', 27],
  ['Nội dung chuyển khoản', 54],
  ['Mã giao dịch ngân hàng', 30],
  ['Đối tượng', 16],
] as const;

function text(value: string | null) {
  return { type: String, value: value ?? '' };
}

function pvcdPoints2027(amount: number): number {
  if (amount < 20_000) return 0;
  if (amount < 40_000) return 3;
  if (amount < 60_000) return 5;
  if (amount < 100_000) return 7;
  if (amount < 120_000) return 8;
  return 10;
}

function donationRow(donation: DonationExportRow, index: number): Row {
  const student = donation.donorType === 'student';
  const confirmed = donation.status === 'CONFIRMED';
  return [
    { type: Number, value: index + 1 },
    text(donation.fullName || 'Khách ẩn danh'),
    text(student ? donation.studentId : null),
    text(student ? donation.studentClass : null),
    text(student ? donation.studentEmail : null),
    { type: Number, value: donation.amount, format: '#,##0' },
    student && confirmed
      ? { type: Number, value: pvcdPoints2027(donation.amount) }
      : null,
    text(confirmed ? 'Đã xác nhận' : 'Chưa xác nhận'),
    {
      type: Date,
      value: new Date(donation.transferDate),
      format: 'dd/mm/yyyy',
    },
    text(donation.confirmedAt && confirmationTime.format(donation.confirmedAt)),
    text(donation.transferCode),
    text(donation.transferContent ?? donation.transferCode),
    text(donation.bankTransactionRef),
    text(student ? 'Sinh viên' : 'Khách'),
  ];
}

export async function writeDonationExport(donations: DonationExportRow[]) {
  const header: Row = columns.map(([value]) => ({
    ...text(value),
    fontWeight: 'bold',
    backgroundColor: '#FFF0E3',
  }));
  const workbook = await writeExcelFile(
    [header, ...donations.map(donationRow)],
    {
      sheet: 'Ủng hộ 2027',
      columns: columns.map(([, width]) => ({ width })),
      stickyRowsCount: 1,
      autoFilter: donations.length
        ? {
            from: { row: 1, column: 1 },
            to: { row: donations.length + 1, column: columns.length },
          }
        : undefined,
    },
  ).toArrayBuffer();
  return Buffer.from(workbook);
}
