# Cách nhóm cùng làm việc

Cả nhóm làm xuyên Web, Backend, Mobile và AI. Chọn người thực hiện và người review theo đầu việc, không chia cố định theo tầng.

1. Tạo issue có MF/FR/UC khi áp dụng, phạm vi và tiêu chí nghiệm thu. Công việc dependency, CI, security hoặc docs không được tự bịa mã truy vết.
2. Tạo nhánh ngắn từ `main` theo quy ước: `feat/<feature-name>`, `fix/<bug-name>` hoặc `docs/<topic>`, ví dụ `feat/mf05-alert-list` hoặc `fix/mf06-unknown-identity`. Coding agent có thể dùng prefix bắt buộc của công cụ.
3. Làm code và cập nhật tài liệu/contract trong cùng PR. Một PR có thể chạm nhiều ứng dụng nếu phục vụ cùng một hành vi.
4. Ghi rõ đã kiểm thử gì. Nhờ một thành viên khác review, xử lý góp ý và squash merge. Lịch sử được giữ trong PR; chỉ xóa nhánh thủ công sau khi nhóm xác nhận không còn công việc tiếp nối và worktree liên quan đã sạch.
5. Khi đổi contract hai repo, có thể chuẩn bị hai PR song song nhưng phải merge contract chuẩn vào `smartsite` trước. Sau đó lấy SHA cuối trên `main`, cập nhật schema/provenance trong `smartsite-ai`, chạy paired checks rồi mới merge PR AI. Không giả định hai repo deploy đồng thời; breaking change phải hỗ trợ chuyển tiếp theo version.

`main` là nhánh tích hợp chung; ban đầu không cần thêm nhánh `develop` dài hạn. Không force-push lên nhánh dùng chung.

## CI hiện tại và giới hạn

CI ứng dụng chạy lint, typecheck, tests, build/export và Docker smoke. Trước PR chạy `pnpm check`, `pnpm peers check` và các bước tích hợp liên quan. Không gọi API trả phí trong tests; báo rõ phần chưa kiểm thử trên thiết bị/GPU.

PR chỉ chạy các workspace bị ảnh hưởng và bên phụ thuộc: sửa Web/Backend/Mobile
thì chạy phần tương ứng; sửa API client chạy thêm Web/Mobile; sửa contracts chạy
cả ba. Thay đổi lockfile, cấu hình chung hoặc file chưa phân loại chạy đầy đủ.
PR chỉ sửa tài liệu thông thường bỏ các job ứng dụng. Main và chạy thủ công luôn
kiểm tra đầy đủ. Check tổng `verify` chỉ đạt khi mọi job đã chọn đều thành công;
job cần chạy mà bị bỏ qua hoặc hủy không được xem là đạt. `pnpm check` ở local
vẫn kiểm tra toàn dự án.

Với Organization Free và repo private, quy tắc review ở trên là quy ước nhóm; không khẳng định GitHub đang cưỡng chế protected branch. Xem [tài liệu GitHub về protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

## Trước khi commit

Dùng `git diff --cached` để xem nội dung sắp đưa lên Git. Chỉ dùng dữ liệu giả cho fixture. File cấu hình mẫu phải chứa giá trị giả; secrets, video camera, ảnh/mẫu khuôn mặt và trọng số model lưu ngoài Git.

Không chọn người review hay đưa tên thành viên vào CODEOWNERS khi chưa có phân công của nhóm.
