# Kế hoạch sửa Camera và Giám sát MF05/MF06

Phạm vi gồm thiết lập camera, liên kết vùng, chính sách PPE, quyền ra vào, video và khả năng phục hồi của AI. Giữ nguyên model, quyền theo công trường và tài khoản camera.

## 1. Tái hiện và khoanh lỗi

- Đối chiếu theo Site, camera, phiên trình duyệt, thế hệ tiến trình, phiên bản cấu hình và thời gian UTC. Phân biệt ảnh /preview, video thực nhận, kết quả AI khớp khung và biên nhận cấu hình.
- Ghi mã lỗi an toàn trước khi tiến trình con kết thúc. Không ghi URL nguồn, token, ảnh hay nội dung lỗi thô. Phân biệt lệnh dừng chủ động, hết quyền, nguồn mất kết nối và lỗi xử lý.
- Dùng nguồn giả mô phỏng mất kết nối giữa phản hồi, timeout, 401/403, 409 cấu hình, 429 người xem, 503 và tiến trình thoát. Mỗi lỗi phải có kiểm thử tái hiện trước bản sửa. Không quy nguyên nhân buổi demo cho một lỗi mô phỏng.

## 2. Giữ hình và phục hồi

- Xử lý gián đoạn mạng tạm thời bằng cơ chế thử lại có giới hạn hiện có. Không bỏ qua xác thực, thời hạn phiên hoặc các lỗi dữ liệu.
- Với webcam, xác nhận nguồn trình duyệt còn phát và đúng phiên. Khi AI dừng, kiểm tra điều kiện chuyển sang hình gốc. Không thay webcam từ máy khác. Với RTSP, chỉ một tiến trình sở hữu nguồn, tách phát video khỏi vòng suy luận và kiểm tra nguồn có thể phát khi model lỗi.
- Chỉ Backend được cấp lại phiên phân tích sau khi xác minh công trường, quyền, phiên nguồn và cấu hình. Chặn chạy trùng, không tự bật lại camera đã tắt. Ngừng thử sau giới hạn, nêu lý do và cho phép thử lại.
- Bỏ lớp nhận diện khi sai phiên hoặc thiếu khung mới. Không trình bày ảnh cũ như video trực tiếp.

## 3. Giao diện theo việc cần làm

- Chọn công trường và camera một lần. Cho phép mở thẳng Nguồn hình, Vùng giám sát, PPE, Giám sát. Bỏ số thứ tự bắt buộc. Chỉ khóa hành động thiếu dữ liệu thật sự, giải thích thiếu gì và đường khắc phục. Giữ cảnh báo khi đổi camera có bản nháp.
- Tách lưu nguồn, áp dụng cấu hình, máy AI xác nhận và việc đang có hình. Nêu rõ khi máy AI chưa kết nối. Có thao tác kiểm tra lại. Không bắt nhập lại RTSP khi chỉ cần áp dụng cấu hình.
- Vùng hiển thị chính sách ra vào, quyền công nhân, vùng chồng lấn, PPE đang áp dụng. Điều hướng đúng công trường và vùng. Không cấp quyền qua thao tác chọn tên.
- Giám sát tách tình trạng video và AI, thời điểm khung gần nhất, lý do mất kết nối và thao tác phục hồi. Kiểm thử bàn phím, tiếng Việt/Anh và màn hình hẹp.

## 4. Điều kiện phát hành và nghiệm thu

- Chạy kiểm thử từng phần, kiểm tra kiểu và CI. Phát hành từng phần có phương án quay lại phiên bản trước. Không đổi cấu hình công trường thật khi chỉ thử giao diện.
- Trên đúng công trường thử, dùng hai máy Manager và Safety với RTSP và webcam cùng lúc. Đo trong 30 phút số khung video mới, số kết quả AI khớp, khoảng trống dài nhất và thời gian hồi phục sau ngắt nguồn thử. Không tính HTTP 101, 200 hay trạng thái RUNNING là bằng chứng đủ.
- Kiểm tra camera thứ hai không bị ảnh hưởng, quyền bị thu hồi phải dừng, thiếu PPE vẫn báo độc lập với Zone, không gửi cảnh báo trùng khi kết nối lại. Chỉ đóng từng mục khi có bằng chứng. Nếu không có thiết bị hoặc quyền, ghi chưa nghiệm thu.

## Kết quả lần sửa đầu tiên

- Đã tái hiện và sửa trên mã nguồn trường hợp HTTP bị ngắt giữa phản hồi khi đọc webcam. Tiến trình webcam do máy chủ khởi chạy có thêm mã thoát phân loại lỗi. Vẫn có thể nhận mã 1 nếu lỗi xảy ra trước báo cáo.
- Đã bỏ đánh số thao tác, đưa đăng ký lên trước ở công trường trống, hiện lối tắt Giám sát trên máy tính và điện thoại, thêm kiểm tra lại máy AI. Nút Thử lại trên ô được chọn gọi cả luồng video khi đang hiện ảnh dự phòng lỗi.
- Kiểm thử cục bộ AI đạt 3.356 ca, bỏ qua 10 ca. Web đạt 519 ca camera và chạy lại nhóm Giám sát 29 ca sau thay đổi thông báo. TypeScript đạt. Chưa có kết quả từ hai máy thật.
- Chưa xác định ngoại lệ trong buổi demo. Còn phải xác minh việc Backend cấp lại phiên webcam, tách vòng phát RTSP khỏi suy luận và kiểm thử quyền, Zone, PPE trên thiết bị thật. Chưa phát hành các thay đổi này.

## Xác nhận lại vùng sau khi đổi nguồn MF05/MF06

Khi camera có hình nhưng máy AI chưa áp dụng cấu hình, kiểm tra trạng thái góc nhìn trước khi nhập lại RTSP. Đổi địa chỉ nguồn có thể làm thay đổi phiên bản góc nhìn. Chỉ yêu cầu xác nhận lại khi dữ liệu vùng hoặc phiên bản ảnh cho thấy vùng đã cũ.

1. Mở **Vùng giám sát** của đúng camera. Mục **Xác nhận lại góc nhìn camera** tập hợp các vùng đang hoạt động cần xác nhận trong các khu vực đã tải. Tải các trang còn lại nếu có.
2. Chọn từng mục, đối chiếu đa giác với ảnh còn hiệu lực. Chỉnh nếu cần, xác nhận và lưu. Nếu dữ liệu vùng thay đổi trong lúc tải ảnh, chọn lại vùng. Không dùng lại tọa độ của phiên bản trước.
3. Áp dụng cấu hình đã lưu. Kiểm tra máy AI đã nhận đúng phiên bản, sau đó đối chiếu khung hình mới với kết quả phân tích theo phiên nguồn, số thứ tự và thời điểm chụp.

Danh sách trống không chứng minh AI đang chạy. Kiểm tra riêng lỗi quyền, tải dữ liệu, vùng chưa liên kết và trạng thái máy AI. Không tự xác nhận vùng khi đổi mạng hoặc khởi động lại.
