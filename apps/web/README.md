# Web

React/Vite/TypeScript + TanStack Query, Tailwind4. Màn hình nền hiển thị trạng thái kết nối thật; không dùng số liệu sự cố giả.

Từ root: `pnpm dev:web`, `pnpm --filter @smartsite/web build`.

`VITE_API_URL` mặc định http://localhost:3000, không thêm /api/v1. Đây là địa chỉ trình duyệt truy cập được; không dùng tên service Docker `backend`. Khi deploy, thay URL lúc build. Client fetch có timeout/cancellation và validate payload; cache qua TanStack Query.

Thông báo lỗi UI dùng nội dung EN/VI đã duyệt theo loại lỗi và HTTP status. Lỗi không nhận diện được dùng thông báo chung; không hiển thị nguyên văn exception, JSON lỗi hoặc request ID. Các lỗi nghiệp vụ đã biết vẫn có hướng dẫn sửa hoặc tải lại. Chi tiết kỹ thuật tiếp tục nằm trong phản hồi API/log của Backend; trang đăng nhập và đổi mật khẩu không có khối Error details.

Chưa có auth, routes nghiệp vụ hoặc component kit shadcn. Thêm theo màn hình/use case thực tế; không cài Redux nếu chưa có shared client state.

## Giám sát camera MF05/MF06

Video trực tiếp vẫn cập nhật khi kết quả AI đến muộn. Trước khi vẽ, trình duyệt đối chiếu phiên và thời gian của ảnh đang hiển thị. Khung người di động biến mất khi độ trễ vượt 250 ms. Vật thể PPE bổ sung chỉ hiện trên khung hình khớp. Khi không có kết quả hợp lệ, màn hình phân biệt thiếu dữ liệu AI với kết quả đếm bằng 0.

Chạy `pnpm --filter @smartsite/web exec playwright test camera-overlay.e2e.ts` để kiểm tra vị trí khung và thời điểm ẩn trên Chrome ở chiều rộng 390 và 1366 px. Bài thử dùng ảnh tổng hợp tại máy, chưa đo tốc độ hay độ chính xác trên camera thật.
