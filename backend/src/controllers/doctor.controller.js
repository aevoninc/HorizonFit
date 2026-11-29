// controllers/doctorController.js
import asyncHandler from "../utils/asyncHandler.js";
import User from "../model/user.model.js";
import PatientProgramTask from "../model/patientProgramTask.model.js";
import PatientTrackingData from "../model/patientTrackingData.model.js";
import PatientTaskLog from "../model/patientTaskLog.model.js";
import ConsultationBooking from "../model/consultationBooking.model.js";
import Weight_Loss from "../utils/weightLossProgram.js";
import RefreshTokenModel from "../model/refreshToken.model.js";
import ProgramTemplate from "../model/programTemplateSchema.model.js";
import { DOCTOR_EMAIL, DOCTOR_NAME, ADMIN_MAIL } from "../constants.js";
import {
  sendConsultationUpdateEmail,
  sendPatientWelcomeEmail,
  sendTaskAssignmentEmail,
} from "../utils/mailer.js";
import weeklyLog from "../model/normalPlanModels/weeklyLog.model.js";
import TimeSlot from "../model/timeSlot.model.js";
import ConsultationAvailability from "../model/consultationAvailability.model.js";
import { DEFAULT_AVAILABLE_DAYS } from "../utils/consultationAvailability.js";
import mongoose from "mongoose";
import DailyLog from "../model/normalPlanModels/dailyLog.model.js";
import PatientZoneProgress from "../model/normalPlanModels/patientZoneProgress.model.js";
import HabitLog from "../model/habitLog.model.js";
import RecommendationsCache from "../model/normalPlanModels/recommendationsCache.model.js";
import { generateZoomMeetingLink } from "../utils/zoom.service.js";

export async function createDoctor(name, email, password, mobileNumber) {

  const patient = await User.create({
    name,
    email,
    password,
    mobileNumber,
    role: "Doctor",
    isActive: true,
    planTier: "premium",
    currentZone: 1,
    status: "active"
  });

  console.log("Doctor created successfully:", patient);
};
// @desc    Create a new Patient (Manual process done by Doctor/Admin)
// @route   POST /api/doctor/create-patient
// @access  Private (Requires Doctor role via middleware)
const createPatient = asyncHandler(async (req, res) => {
  const {
    name,
    email,
    mobileNumber,
    password,
    assignedCategory,
    programStartDate,
    assignFixedMatrix,
  } = req.body;

  if (!name || !email || !mobileNumber || !password || !assignedCategory) {
    return res.status(400).json({
      message:
        "Please provide name, email, mobile number, password, and assigned category.",
    });
  }
  try {
    const userExists = await User.findOne({
      $or: [{ email }, { mobileNumber }]
    });
    if (userExists) {
      const duplicateField = userExists.email === email ? "email" : "mobile number";
      return res.status(400).json({
        message: `User already exists with this ${duplicateField}: ${userExists.email === email ? email : mobileNumber}`
      });
    }

    const patient = await User.create({
      name,
      email,
      password,
      mobileNumber,
      role: "Patient",
      planTier: "normal", // Default to normal for manual creation
      assignedCategory,
      programStartDate: programStartDate || new Date(),
    });
    console.log("Patient created successfully:", patient);
    if (!patient || !patient.assignedCategory) {
      return res
        .status(400)
        .json({ message: "Invalid patient data received." });
    }



    // Move the email and response OUTSIDE the if block so it always runs
    try {
      await sendPatientWelcomeEmail(email, name, DOCTOR_NAME, password);
    } catch (emailError) {
      console.error("Failed to send welcome email:", emailError);
    }

    // ALWAYS return the patient object at the same level
    return res.status(201).json({
      success: true,
      message: "Patient created successfully.",
      patient: patient, // Keep this consistent!
    });
  } catch (error) {
    console.error("Error creating patient:", error);
    res.status(500).json({ message: "Server error while creating patient.", error: error.message });
  }
});

// @desc    Get list of all Patients (for Doctor's dashboard view)
// @route   GET /api/doctor/patients
// @access  Private/Doctor
const getPatientList = asyncHandler(async (req, res) => {
  const patients = await User.find({ role: "Patient" }).select(
    "-deactivationDate -password -createdAt -updatedAt"
  );
  res.status(200).json({
    success: true,
    count: patients.length,
    patients,
  });
});

// @desc    Doctor allocates tasks and program metrics to a specific patient
// @route   POST /api/doctor/allocate-tasks/:patientId
// @access  Private/Doctor
const allocateTasks = asyncHandler(async (req, res) => {
  const { patientId } = req.params;
  const { tasks } = req.body;
  // 1. Validation: Check if the patient exists
  const patient = await User.findById(patientId).select(
    "-createdAt -updatedAt -password -programStartDate"
  );
  if (!patient || patient.role !== "Patient") {
    return res
      .status(404)
      .json({ message: "Patient not found or is not a Patient account." });
  }

  // 2. Validation: Ensure tasks array is provided
  if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
    return res
      .status(400)
      .json({ message: "No tasks provided for allocation." });
  }

  // 4. Prepare the tasks for bulk insertion (Splitting by Day)
  const tasksToInsert = [];

  tasks.forEach((task) => {
    // If daysApplicable is provided and has items, create a separate entry for each day
    if (
      task.daysApplicable &&
      Array.isArray(task.daysApplicable) &&
      task.daysApplicable.length > 0
    ) {
      task.daysApplicable.forEach((day) => {
        tasksToInsert.push({
          patientId,
          title: task.title,
          category: task.category || "mindset",
          description: task.description,
          zone: task.zone,
          programWeek: task.programWeek,
          frequency: task.frequency,
          daysApplicable: [day], // Now stores only one day per document
          timeOfDay: task.timeOfDay,
          metricRequired: task.metricRequired || null,
          status: "Pending",
        });
      });
    } else {
      // If no days are specified (e.g., 'OneTime' or 'Daily' without day array),
      // just push the task as a single entry
      tasksToInsert.push({
        patientId,
        title: task.name,
        category: task.category || "mindset",
        description: task.description,
        zone: task.zone,
        programWeek: task.programWeek,
        frequency: task.frequency,
        daysApplicable: task.daysApplicable || [],
        timeOfDay: task.timeOfDay,
        metricRequired: task.metricRequired || null,
        status: "Pending",
      });
    }
  });

  // 5. Insert all expanded tasks into the database
  const newTasks = await PatientProgramTask.insertMany(tasksToInsert);

  await sendTaskAssignmentEmail(
    patient.email,
    patient.name,
    DOCTOR_NAME,
    `New Program Tasks Assigned`,
    null,
    `You have been assigned ${newTasks.length} new individual task entries as part of your health program. Please log in to your dashboard to view and start completing them.`
  );

  res.status(201).json({
    message: `${newTasks.length} task entries allocated to patient ${patientId} successfully.`,
    allocatedTasks: newTasks.map((t) => ({
      _id: t._id,
      description: t.description,
      programWeek: t.programWeek, // Fixed name to match your schema (programWeek)
      day: t.daysApplicable[0] || "N/A",
    })),
  });
});

// @desc    View all tracking data and tasks for a single Patient
// @route   GET /api/doctor/progress/:patientId
// @access  Private/Doctor
const getPatientProgress = asyncHandler(async (req, res) => {
  // 1. If this is the patient viewing their own progress:
  // const patientId = req.user._id;

  // If this is the Doctor viewing a specific patient:
  const { patientId } = req.params;

  const patient = await User.findById(patientId).select("-password -__v");
  if (!patient) {
    return res.status(404).json({ message: "Patient not found." });
  }

  // 2. Run queries in parallel for better performance
  const [progressData, programTasks, taskLogs, bookings] = await Promise.all([
    PatientTrackingData.find({ patientId }).sort({ dateRecorded: 1 }),
    PatientProgramTask.find({ patientId }).sort({
      programWeek: 1,
      createdAt: 1,
    }),
    PatientTaskLog.find({ patientId }).sort({ completionDate: 1 }),
    ConsultationBooking.find({ patientId }).sort({ requestedDateTime: -1 }), // Fixed field name
  ]);

  // 3. Calculate weeklyProgress (weeks 1-15)
  const weeklyProgress = [];
  for (let week = 1; week <= 15; week++) {
    const tasksInWeek = programTasks.filter((t) => t.programWeek === week);
    if (tasksInWeek.length > 0) {
      const completedInWeek = taskLogs.filter((l) =>
        tasksInWeek.some((t) => t._id.toString() === l.taskId.toString())
      ).length;
      weeklyProgress.push({
        week: `Week ${week}`,
        completion: Math.round((completedInWeek / tasksInWeek.length) * 100),
      });
    }
  }

  // 4. Calculate zoneProgress (zones 1-5)
  const zoneProgress = [];
  for (let z = 1; z <= 5; z++) {
    const tasksInZone = programTasks.filter((t) => t.zone === z);
    const completedInZone = taskLogs.filter((l) =>
      tasksInZone.some((t) => t._id.toString() === l.taskId.toString())
    ).length;

    zoneProgress.push({
      zone: `Zone ${z}`,
      tasks: tasksInZone.length,
      completed: completedInZone,
    });
  }

  res.status(200).json({
    message: "Progress data retrieved successfully",
    patient,
    trackingData: progressData,
    programTasks: programTasks,
    taskLogs: taskLogs, // Added this to the response so frontend can show ticks/completion
    bookings: bookings,
    weeklyProgress,
    zoneProgress,
  });
});

// @desc    Doctor updates a Master Task assigned to a patient
// @route   PATCH /api/doctor/tasks/:taskId
// @access  Private/Doctor
const updateTask = asyncHandler(async (req, res) => {
  // taskId comes from the URL parameter
  const { taskId } = req.params;
  // updateFields comes from the Doctor's request body
  const updateFields = req.body;

  // Find the task by ID and update the fields provided in the body.
  const task = await PatientProgramTask.findOneAndUpdate(
    { _id: taskId },
    { $set: updateFields },
    {
      new: true, // Return the document *after* the update
      runValidators: true, // Crucial: Re-run Mongoose schema validators (e.g., for 'frequency', 'daysApplicable')
    }
  );

  if (!task) {
    return res.status(404).json({ message: "Master Task not found." });
  }

  res.status(200).json({ message: "Task updated successfully.", task });
});

// @desc    Doctor deletes a Master Task assigned to a patient
// @route   DELETE /api/doctor/tasks/:taskId
// @access  Private/Doctor
const deleteTask = asyncHandler(async (req, res) => {
  const { taskId } = req.params;
  try {
    // 1. Delete the Master Task
    const deletedTask = await PatientProgramTask.findByIdAndDelete(taskId);

    if (!deletedTask) {
      return res.status(404).json({ message: "Master Task not found." });
    }

    // 2. Delete all associated Patient Task Logs (CRITICAL for data integrity)
    await PatientTaskLog.deleteMany({ taskId });

    res.status(200).json({
      message: "Task and all associated compliance logs deleted successfully.",
    });
  } catch (error) {
    console.error("Error deleting task and associated logs:", error);
    res.status(500).json({ message: error.message });
  }
});

// @desc    Get all pending and confirmed consultation requests for the logged-in Doctor
// @route   GET /api/doctor/consultations
// @access  Private/Doctor
// backend/src/controllers/doctor.controller.js
const getConsultationRequests = asyncHandler(async (req, res) => {
  // 1. Fetch EVERY booking in the system (No doctorId filter)
  const bookings = await ConsultationBooking.find()
    .populate("patientId", "name email")
    .sort({ createdAt: -1 });
  // 2. Format data to match exactly what your Frontend expects
  const formattedBookings = bookings.map((b) => {
    const booking = b.toObject();

    // Map the DB statuses to the lowercase statuses your frontend uses
    const statusMap = {
      "Payment Successful": "pending",
      Confirmed: "confirmed",
      Completed: "completed",
      Cancelled: "cancelled",
      Refunded: "cancelled",
    };

    return {
      id: booking._id,
      patientName: booking.patientName || booking.patientId?.name || "Guest User",
      patientEmail: booking.patientId?.email || booking.patientEmail || "N/A",
      date: booking.requestedDateTime
        ? new Date(booking.requestedDateTime).toLocaleDateString()
        : "N/A",
      time: booking.requestedDateTime
        ? new Date(booking.requestedDateTime).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })
        : "N/A",
      status: statusMap[booking.status] || "pending", // Fallback to pending
      type: booking.patientQuery || "General Consultation",
      notes: booking.notes || booking.cancellationReason || "",
      zoomLink: booking.zoomLink || "",
    };
  });

  res.status(200).json({
    success: true,
    bookings: formattedBookings,
  });
});

// @desc    Doctor confirms, reschedules, or cancels a consultation request
// @route   PATCH /api/doctor/consultations/:bookingId
// @access  Private/Doctor
const updateConsultationStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, confirmedDateTime, notes } = req.body;

  // Status mapping to match DB Enum
  const statusMap = {
    pending: "Payment Successful",
    confirmed: "Confirmed",
    rescheduled: "Rescheduled",
    cancelled: "Cancelled",
    completed: "Completed",
  };

  const dbStatus = statusMap[status] || status;

  if (!id) {
    return res
      .status(400)
      .json({ message: "Invalid booking status provided. patient ID is missing" });
  }

  // 1. Validation
  if (
    !["pending", "confirmed", "rescheduled", "cancelled", "completed"].includes(
      status
    )
  ) {
    return res
      .status(400)
      .json({ message: "Invalid booking status provided." });
  }

  const existingBooking = await ConsultationBooking.findById(id);
  if (!existingBooking) {
    return res.status(404).json({ message: "Booking not found." });
  }

  const updateData = { status: dbStatus, notes: notes || undefined };

  if (dbStatus === "Confirmed" || dbStatus === "Rescheduled") {
    if (!confirmedDateTime) {
      return res.status(400).json({
        message:
          "Confirmed date and time is required for confirmation/rescheduling.",
      });
    }
    updateData.confirmedDateTime = new Date(confirmedDateTime);

    // Auto-generate Zoom meeting link if one doesn't exist yet
    if (!existingBooking.zoomLink) {
      try {
        const zoomLink = await generateZoomMeetingLink({
          topic: `HorizonFit Consultation - ${existingBooking.patientName || "Patient"}`,
          startTime: confirmedDateTime || existingBooking.requestedDateTime,
        });
        updateData.zoomLink = zoomLink;
      } catch (zoomErr) {
        console.error("Failed to generate Zoom link during status update:", zoomErr);
      }
    }
  }

  // 2. Perform the update
  const updatedBooking = await ConsultationBooking.findOneAndUpdate(
    { _id: id },
    { $set: updateData },
    { new: true }
  );

  // 3. Success Response sent FIRST to avoid frontend waiting for emails
  res.status(200).json({
    message: `Booking status updated to ${dbStatus} and patient notification initiated.`,
    booking: updatedBooking,
  });

  // 4. Send Email Notification (Background task - non-blocking)
  (async () => {
    try {
      const user = await User.findById(updatedBooking.patientId).select(
        "email name"
      );

      const email = user?.email || updatedBooking.patientEmail;
      const name = user?.name || updatedBooking.patientName || "Valued Patient";

      if (email) {
        console.log("Email Sending")
        await sendConsultationUpdateEmail({
          recipient: email,
          personName: name,
          otherPartyName: DOCTOR_NAME || "Your Specialist",
          status: dbStatus,
          dateTime:
            updatedBooking.confirmedDateTime || updatedBooking.requestedDateTime,
          zoomLink: updatedBooking.zoomLink || "",
        });
        console.log("Completed")
      }
    } catch (emailError) {
      console.error("Background email notification failed:", emailError);
    }
  })();
});

// @desc    Get list of Patients whose 15-week program is completed
// @route   GET /api/doctor/patients/completed
// @access  Private/Doctor
const getCompletedPatients = asyncHandler(async (req, res) => {
  const completedPatients = await User.find({
    role: "Patient",
    isActive: true,
    currentZone: 5,        // ✅ must be in final zone
    currentDay: { $gte: 21 }, // ✅ must have reached or passed day 21
  }).select("name email programStartDate assignedCategory currentZone currentDay");

  if (completedPatients.length === 0) {
    return res.status(200).json({
      message: "No patients found who have completed the program.",
      patients: [],
    });
  }

  res.status(200).json({
    patients: completedPatients,
    count: completedPatients.length,
  });
});

// @desc    Doctor deactivates a patient account (for audit/program end)
// @route   PATCH /api/doctor/patient/:patientId/deactivate
// @access  Private/Doctor
const deactivatePatient = asyncHandler(async (req, res) => {
  const { patientId } = req.params;

  const patient = await User.findOneAndUpdate(
    { _id: patientId, role: "Patient" },
    { isActive: false },
    { new: true }
  );

  if (!patient) {
    return res.status(404).json({ message: "Patient not found." });
  }

  res.status(200).json({
    message: "Patient account successfully deactivated.",
    patient: {
      _id: patient._id,
      email: patient.email,
      isActive: patient.isActive,
    },
  });
});

// @desc    Get list of Deactivated Patients
// @route   GET /api/doctor/patients/deactivated
// @access  Private/Doctor
const getDeactivatedPatients = asyncHandler(async (req, res) => {
  const deactivatedPatients = await User.find({
    role: "Patient",
    isActive: false,
  }).select("name email deactivationDate assignedCategory");
  if (deactivatedPatients.length === 0) {
    return res
      .status(200)
      .json({ message: "No deactivated patients found.", patients: [] });
  }
  res.status(200).json(deactivatedPatients);
});

// @desc    Get Bookings with null patientId
// @route   GET /api/doctor/get-new-consultancy-request
// @access  Private/Doctor
const getNewConsultancyRequest = asyncHandler(async (req, res) => {
  const bookings = await ConsultationBooking.find();
  if (bookings.length === 0) {
    return res.status(200).json({
      message: "No bookings found with null patientId.",
      bookings: [],
    });
  }

  const formattedBookings = bookings.map((b) => {
    const booking = b.toObject();

    // Map the DB statuses to the lowercase statuses your frontend uses
    const statusMap = {
      "Payment Successful": "pending",
      Confirmed: "confirmed",
      Completed: "completed",
      Cancelled: "cancelled",
      Refunded: "cancelled",
    };

    return {
      id: booking._id,
      patientName: booking.patientName || booking.patientId?.name || "Guest User",
      patientEmail: booking.patientId?.email || booking.patientEmail || "N/A",
      date: booking.requestedDateTime
        ? new Date(booking.requestedDateTime).toLocaleDateString()
        : "N/A",
      time: booking.requestedDateTime
        ? new Date(booking.requestedDateTime).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })
        : "N/A",
      status: statusMap[booking.status] || "pending", // Fallback to pending
      type: booking.patientQuery || "General Consultation",
      notes: booking.notes || booking.cancellationReason || "",
      zoomLink: booking.zoomLink || "",
    };
  });

  res.status(200).json({
    success: true,
    bookings: formattedBookings,
  });
});

// @desc    Doctor deletes a Patient account and all associated data
// @route   DELETE /api/doctor/patient/:patientId
// @access  Private/Doctor
const deletePatient = asyncHandler(async (req, res) => {
  const { patientId } = req.params; // This is the User._id // 1. CRITICAL FIX: Delete ALL associated records using deleteMany({ patientId: ... }) //    We use deleteMany because multiple logs/tasks are linked to one patientId.

  const logResult = await PatientTaskLog.deleteMany({ patientId: patientId });
  const taskResult = await PatientProgramTask.deleteMany({
    patientId: patientId,
  });
  const trackingResult = await PatientTrackingData.deleteMany({
    patientId: patientId,
  }); // Note on refreshToken: If this model links the token via 'userId' or similar, // you must use deleteMany({ userId: patientId }). If it truly links by patientId as _id, // then the original findByIdAndDelete might be okay, but deleteMany is safer. // Assuming it links by a patient/user ID field:
  const tokenResult = await RefreshTokenModel.deleteMany({ userId: patientId }); // Adjust 'userId' field name if necessary // 2. Delete the main User (Patient) account

  const patient = await User.findOneAndDelete({
    _id: patientId,
    role: "Patient",
  });

  const weeklyLogResult = await weeklyLog.deleteMany({
    patientId: patientId,
  });

  const timeSlotResult = await TimeSlot.deleteMany({
    patientId: patientId,
  });

  const consultationResult = await ConsultationBooking.deleteMany({
    patientId: patientId,
  });

  const npProgressResult = await PatientZoneProgress.deleteMany({
    patientId: patientId,
  });

  if (!patient) {
    // Check only the User model for existence
    return res.status(404).json({ message: "Patient not found." });
  } // 3. Provide comprehensive success response

  res.status(200).json({
    message:
      "Patient account and all associated data successfully deleted (Hard Delete).",
    summary: {
      user: patient._id,
      logsDeleted: logResult.deletedCount,
      tasksDeleted: taskResult.deletedCount,
      trackingDeleted: trackingResult.deletedCount,
      tokensDeleted: tokenResult.deletedCount,
    },
  });
});

const assignProgramToPatient = asyncHandler(async (req, res) => {
  const { patientId } = req.params;
  const { templateId } = req.body;

  // 1. Find the fixed matrix template
  const template = await ProgramTemplate.findById(templateId);
  if (!template) {
    res.status(404);
    throw new Error("Program Template not found");
  }

  // 2. Check if the patient already has tasks to avoid double-assignment (Optional)
  const existingTasks = await PatientProgramTask.findOne({ patientId });
  if (existingTasks) {
    // You can either delete old tasks or stop the process
    // For safety, let's just warn:
    // return res.status(400).json({ message: "Patient already has an assigned program" });
  }

  // 3. Map the Fixed Matrix tasks to the Patient Task Model
  // We transform the 'blueprint' tasks into 'live' patient tasks
  const tasksToInsert = template.tasks.map((task) => ({
    title: task.name,
    patientId: patientId, // Links each task to this specific patient
    description: task.description,
    programWeek: task.programWeek,
    zone: task.zone,
    frequency: task.frequency,
    daysApplicable: task.daysApplicable,
    timeOfDay: task.timeOfDay,
    metricRequired: template.metricType, // Inherit from template
    status: "Pending", // Always starts as pending
    dateAssigned: new Date(),
  }));

  // 4. Bulk Insert into the PatientProgramTask model
  // This is much faster than a loop
  const assignedTasks = await PatientProgramTask.insertMany(tasksToInsert);

  res.status(201).json({
    success: true,
    message: `Program '${template.name}' (with ${assignedTasks.length} tasks) assigned to patient successfully.`,
    data: assignedTasks,
  });
});

// @desc    Create a new Program Template
// @route   POST /api/templates
const createTemplate = asyncHandler(async (req, res) => {
  const { name, category, tasks } = req.body;

  // 1. Validate that category exists and matches the Enum
  if (!category || !["Weight Gain", "Weight Loss"].includes(category)) {
    res.status(400);
    throw new Error("Category must be 'Weight Gain' or 'Weight Loss'");
  }

  const exists = await ProgramTemplate.findOne({ name });
  if (exists) {
    res.status(400);
    throw new Error("Template name already exists");
  }

  // 2. Map 'category' to 'metricType'
  const template = await ProgramTemplate.create({
    name,
    metricType: category,
    tasks: tasks || [],
  });

  res.status(201).json(template);
});

// @desc    Get all Templates (for the Doctor's dropdown)
// @route   GET /api/templates
const getAllTemplates = asyncHandler(async (req, res) => {
  // Select 'metricType' instead of 'category'
  const templates = await ProgramTemplate.find({}).select(
    "name metricType createdAt"
  );
  res.status(200).json(templates);
});

// @desc    Get single Template details
// @route   GET /api/templates/:id
const getTemplateById = asyncHandler(async (req, res) => {
  const template = await ProgramTemplate.findById(req.params.id);
  if (!template) {
    res.status(404);
    throw new Error("Template not found");
  }
  res.status(200).json(template);
});

// @desc    Update Template (Modify the 15-week matrix)
// @route   PUT /api/templates/:id
const updateTemplate = asyncHandler(async (req, res) => {
  const template = await ProgramTemplate.findById(req.params.id);

  if (!template) {
    res.status(404);
    throw new Error("Template not found");
  }

  // Debugging: Log the whole body to see what keys actually exist

  template.name = req.body.name || template.name;

  // Explicitly check for category or metricType
  const newMetricType = req.body.category || req.body.metricType;

  if (newMetricType) {
    template.metricType = newMetricType;
  }

  // Update tasks
  if (req.body.tasks) {
    template.tasks = req.body.tasks;
  }

  const updatedTemplate = await template.save();
  res.json(updatedTemplate);
});

// @desc    Delete Template
// @route   DELETE /api/templates/:id
const deleteTemplate = asyncHandler(async (req, res) => {
  const template = await ProgramTemplate.findById(req.params.id);
  if (template) {
    await template.deleteOne();
    res.json({ message: "Template removed" });
  } else {
    res.status(404);
    throw new Error("Template not found");
  }
});

const seedWeightLossTemplate = async (req, res) => {
  // Your fixed matrix file

  const template = await ProgramTemplate.findOneAndUpdate(
    { name: "Weight Loss" },
    {
      name: "Weight Loss",
      category: "Weight Loss",
      tasks: Weight_Loss,
    },
    { upsert: true, new: true }
  );
  // res.status(200).json({ message: "Template Seeded Successfully", template });
};

// ─── TIME SLOT MANAGEMENT ────────────────────────────────────────────────────

// GET /api/v1/doctor/time-slots — all slots (doctor view)
const getTimeSlotsDoctor = asyncHandler(async (req, res) => {
  const slots = await TimeSlot.find().sort({ period: 1, sortOrder: 1, time: 1 });
  const availability = await ConsultationAvailability.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { availableDays: DEFAULT_AVAILABLE_DAYS } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
  res.status(200).json({
    success: true,
    slots,
    availableDays: availability.availableDays,
    unavailableDates: availability.unavailableDates || [],
  });
});

// PATCH /api/v1/doctor/consultation-availability — update recurring and one-off availability
const updateConsultationAvailability = asyncHandler(async (req, res) => {
  const { availableDays, unavailableDates } = req.body;
  const updateFields = {};

  if (availableDays !== undefined) {
    if (
      !Array.isArray(availableDays) ||
      availableDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    ) {
      return res.status(400).json({ message: "availableDays must be an array of weekdays from 0 to 6." });
    }
    updateFields.availableDays = [...new Set(availableDays)].sort((a, b) => a - b);
  }
  if (unavailableDates !== undefined) {
    if (!Array.isArray(unavailableDates) || unavailableDates.some((date) => {
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return true;
      const [year, month, day] = date.split("-").map(Number);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      return parsed.getUTCFullYear() !== year ||
        parsed.getUTCMonth() !== month - 1 ||
        parsed.getUTCDate() !== day;
    })) {
      return res.status(400).json({ message: "unavailableDates must contain valid YYYY-MM-DD dates." });
    }
    updateFields.unavailableDates = [...new Set(unavailableDates)].sort();
  }
  if (Object.keys(updateFields).length === 0) {
    return res.status(400).json({ message: "Provide availableDays or unavailableDates to update." });
  }

  const availability = await ConsultationAvailability.findOneAndUpdate(
    { key: "global" },
    { $set: updateFields },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  );
  res.status(200).json({
    success: true,
    availableDays: availability.availableDays,
    unavailableDates: availability.unavailableDates || [],
  });
});

// PATCH /api/v1/doctor/time-slots/:id — toggle active/inactive or update
const toggleTimeSlot = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { isActive, time, period } = req.body;

  const updateFields = {};
  if (typeof isActive === "boolean") updateFields.isActive = isActive;
  if (time) updateFields.time = time;
  if (period) updateFields.period = period;

  const slot = await TimeSlot.findByIdAndUpdate(id, { $set: updateFields }, { new: true });
  if (!slot) return res.status(404).json({ message: "Time slot not found" });
  res.status(200).json({ success: true, slot });
});

// POST /api/v1/doctor/time-slots — add new slot
const addTimeSlot = asyncHandler(async (req, res) => {
  const { time, period } = req.body;
  if (!time || !period) {
    return res.status(400).json({ message: "time and period are required" });
  }
  if (!["morning", "evening"].includes(period)) {
    return res.status(400).json({ message: "period must be morning or evening" });
  }
  const slot = await TimeSlot.create({ time, period, isActive: true });
  res.status(201).json({ success: true, slot });
});

// DELETE /api/v1/doctor/time-slots/:id — remove slot
const deleteTimeSlot = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const slot = await TimeSlot.findByIdAndDelete(id);
  if (!slot) return res.status(404).json({ message: "Time slot not found" });
  res.status(200).json({ success: true, message: "Time slot deleted" });
});

export {
  createPatient,
  getPatientList,
  allocateTasks,
  getPatientProgress,
  updateTask,
  deleteTask,
  getConsultationRequests,
  updateConsultationStatus,
  getCompletedPatients,
  deactivatePatient,
  getDeactivatedPatients,
  getNewConsultancyRequest,
  deletePatient,
  assignProgramToPatient,
  createTemplate,
  getAllTemplates,
  getTemplateById,
  updateTemplate,
  deleteTemplate,
  seedWeightLossTemplate,
  getTimeSlotsDoctor,
  updateConsultationAvailability,
  toggleTimeSlot,
  addTimeSlot,
  deleteTimeSlot,
};
