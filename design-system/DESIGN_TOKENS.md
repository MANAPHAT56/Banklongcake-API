# Design tokens

ค่าจริงอยู่ใน [`tokens.css`](tokens.css) token ใน `@theme` ใช้ได้ทั้ง `var(--color-primary)` และ class ของ Tailwind v4 เช่น `bg-primary` ส่วนที่อยู่ใน `:root` ใช้ผ่าน `var()` หรือ `h-(--size-control-md)`

ห้ามเขียนค่าสีตรงในหน้า ถ้าไม่มี token ที่ตรงความหมาย ให้เพิ่มที่ต้นฉบับ

## สี

| กลุ่ม | Token (`--color-…`) | ใช้เมื่อ |
|---|---|---|
| หลัก | `primary` `-hover` `-active` `-soft`, `on-primary` | การกระทำหลัก ตำแหน่งปัจจุบัน |
| รอง | `secondary` `-hover` `-active`, `on-secondary` | hover และพื้นหลังรอง |
| พื้นผิว | `canvas`, `surface`, `surface-raised`, `surface-sunken`, `overlay` | พื้นหน้า การ์ด กล่องลอย พื้นที่ยุบ ฉากหลัง dialog |
| ข้อความ | `fg`, `fg-secondary`, `fg-muted`, `on-dark` | หลัก รอง ข้อมูลประกอบ บนพื้นเข้ม |
| เส้น | `line`, `line-strong` | เส้นแบ่ง, ขอบของ control |
| ผลลัพธ์ | `success`, `warning`, `danger`, `info` พร้อม `-soft` `-line` | ข้อความแจ้งผลและป้าย |
| อันตราย | `danger-hover`, `danger-active` | ปุ่มที่ลบหรือปิดใช้งาน |
| ปิดใช้ | `disabled`, `on-disabled` | control ที่กดไม่ได้ |

## สีสถานะช่อง

ทุกตัวมีคู่ `-soft`

| Token | สถานะ | ที่มา |
|---|---|---|
| `slot-available` | เปิดใช้งาน | `status = AVAILABLE` |
| `slot-unavailable` | ปิดใช้งาน | `status = UNAVAILABLE` |
| `slot-stocked` | มีสินค้า | `stock_quantity > 0` |
| `slot-empty` | สินค้าหมด | `stock_quantity = 0` |
| `slot-dispensing` | กำลังจ่ายสินค้า | สถานะของตู้ ไม่ใช่ของช่อง |
| `slot-error` | ขัดข้อง | สถานะของตู้ ไม่ใช่ของช่อง |

สถานะปิดใช้งานมาก่อนจำนวนสินค้าเสมอ

## ตัวอักษร

`text-xs` 12, `sm` 14, `base` 16, `lg` 18, `xl` 22, `2xl` 28, `3xl` 36 (px ที่ root 16px) แต่ละขนาดมี line-height ที่เผื่อสระและวรรณยุกต์ไทย ใช้น้ำหนัก 400, 500, 600 และ 700

## ขนาดและระยะ

| เรื่อง | ค่า |
|---|---|
| ระยะ | สเกล Tailwind ฐาน 4px ใช้ 1, 2, 3, 4, 6, 8, 10, 12 |
| มุมโค้ง | `radius-sm` 4, `md` 8, `lg` 12, `xl` 16, `2xl` 20 px |
| เส้นขอบ | `--border-width` 1px, `--border-width-strong` 2px |
| เงา | `shadow-sm`, `md`, `lg` สำหรับสิ่งที่ลอยเหนือหน้า |
| ไอคอน | `--size-icon-sm` 16, `md` 20, `lg` 24 px |
| ปุ่มและช่องกรอก | `--size-control-sm` 36, `md` 44, `lg` 52 px |
| ความกว้าง | `container-page` 80rem, `dialog` 30rem, `mobile` 28rem |
| Breakpoint | `sm` 40, `md` 48, `lg` 64, `xl` 80 rem |

## ลำดับชั้น motion และ focus

- z-index: `--z-sticky` 20, `nav` 30, `overlay` 40, `modal` 50, `toast` 60, `tooltip` 70
- motion: `--duration-fast` 120ms, `--duration-base` 200ms, `ease-standard`, `animate-skeleton`
- focus ring: `--focus-ring-width` 3px, `--focus-ring-offset` 2px, `--focus-ring-color`
- `--opacity-disabled` 0.55 ใช้กับปุ่มไอคอน ปุ่มปกติใช้คู่สี `disabled`
