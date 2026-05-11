import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
dotenv.config();

const transporter = nodemailer.createTransport({
  service: 'Gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
});

export const generateOTP = () => {
  return Math.floor(100000 + Math.random() * 900000).toString();
};

export const generateToken = () => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return Array.from({ length: 64 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
};

export const sendOTPEmail = async (email, name, otp, type) => {
    const isReset = type === 'password_reset';
    const subject = isReset ? 'InvoSmart - Password Reset OTP' : 'InvoSmart - Email Verification OTP';
    const heading = isReset ? 'Password Reset Request' : 'Email Verification';
    const body = isReset
    ? `
        <p>Hello ${name},</p>
        <p>You requested a password reset. Your OTP is:</p>
      `
    : `
        <p>Hello ${name},</p>
        <p>Thank you for registering. Your OTP is: ${otp}</p>
        <p>Please enter this OTP to verify your email address.</p>
      `;
      
    await transporter.sendMail({
        from: process.env.EMAIL_USER,
        to: email,
        subject: subject,
        html: `
            <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:20px">
                <div style="text-align:center;margin-bottom:24px">
                    <h2 style="color:#1a1a2e;margin:0">InvoSmart</h2>
                </div>
                <div style="background:white;border:1px solid #e5e7eb;border-radius:12px;padding:28px">
                    <h3 style="color:#1a1a2e;margin:0 0 10px">${heading}</h3>
                    <p style="color:#6b7280;margin:0 0 24px">${body}</p>
                    <div style="background:#f3f0ff;border-radius:10px;padding:22px;text-align:center;margin-bottom:24px">
                        <div style="font-size:38px;font-weight:700;letter-spacing:12px;color:#6B5CE7">${otp}</div>
                        <p style="color:#6b7280;margin:8px 0 0;font-size:13px">Expires in <strong>15 minutes</strong></p>
                    </div>
                    <p style="color:#9ca3af;font-size:12px;margin:0">If you did not request this, ignore this email.</p>
                </div>
            </div>
        `
    });
};

export const sendInvitationEmail = async (email, name, inviterName, companyName, role, token, personalMessage) => {
    const invitationLink = `${process.env.FRONTEND_URL}/accept-invite?token=${token}`;
    const subject = `Invitation to join ${companyName} on InvoSmart`;
    
    await transporter.sendMail({
        from: process.env.EMAIL_USER,
        to: email,
        subject: subject,
        html: `
            <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:20px">
                <div style="background:white;border:1px solid #e5e7eb;border-radius:12px;padding:28px">
                    <h3 style="color:#1a1a2e;margin:0 0 10px">You've been invited!</h3>
                    <p style="color:#6b7280;margin:0 0 16px">
                        Hi <strong>${name}</strong>,<br><br>
                        <strong>${inviterName}</strong> has invited you to join <strong>${companyName}</strong>
                        as a <strong>${role}</strong>.
                    </p>
                    ${personalMessage ? `<div style="background:#f9f9f9;border-left:3px solid #6B5CE7;padding:10px 14px;margin-bottom:20px;border-radius:4px">
                        <p style="color:#4b5563;margin:0;font-size:13px;font-style:italic">${personalMessage}</p>
                    </div>` : ''}
                    <div style="text-align:center;margin:24px 0">
                        <a href="${invitationLink}"
                        style="
                            background:#6B5CE7;
                            color:#ffffff;
                            padding:13px 32px;
                            border-radius:8px;
                            text-decoration:none;
                            font-weight:600;
                            font-size:15px;
                            display:inline-block;
                        ">
                            Accept Invitation
                        </a>
                    </div>
                    <p style="font-size:12px;color:#9ca3af;word-break:break-all">
                        If the button does not work, copy and paste this link into your browser:<br>
                        <a href="${invitationLink}" style="color:#6B5CE7">
                            ${invitationLink}
                        </a>
                    </p>
                    <div style="background:#fef3c7;border-radius:6px;padding:10px 14px;margin-bottom:16px">
                        <p style="color:#92400e;margin:0;font-size:12px">⚠ This link expires in <strong>48 hours</strong>. Do not share it.</p>
                    </div>
                </div>
            </div>
        `
    });
};